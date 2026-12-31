%% SPDX-License-Identifier: AGPL-3.0-or-later
%% What eta runs: two simulated nodes with the real gateway processes, a script of what happens to
%% them, and what must be true at the end. A Config is a map:
%%   script      [{What, Which, When}], in the order in which the processes that do them start; When is
%%               ms of virtual time, or {within, From, Width} for a random moment (perform/1 has them)
%%   users       the people connected (default 1001 and 1002)
%%   guild       the community's id, which decides which node owns it (gw_run:owners/1)
%%   until       when the run ends, in virtual ms
%%   judge       delivery | newest_copy
-module(gw_sut).
-behaviour(eta_harness).
-export([init/2, processes/1, generate/2, execute/2, check/1, check_final/2, settle_done/1, terminate/1,
         labels/1, describe_op/1]).

-define(A, 'a@sim').
-define(B, 'b@sim').
-define(RIG, 'support@eta_rig').
-define(GUILD, (gw_obs:get(guild_id, none))).
-define(USERS, (gw_obs:get(users, none))).

init(_Seed, Config) ->
    ok = gw_obs:new(),
    gw_obs:put(guild_id, maps:get(guild, Config)),
    gw_obs:put(users, maps:get(users, Config, [1001, 1002])),
    ?RIG:store_settings([<<"a@sim">>, <<"b@sim">>]),
    gw_obs:put(<<"guild">>, ?RIG:guild(?GUILD, ?USERS)),
    {ok, #{config => Config, ops => [], script => [{world, 0, 0} | maps:get(script, Config)]}}.

processes(#{ops := Ops}) -> lists:reverse(Ops).

generate(#{script := [Op | _]}, R) -> pick(Op, R);
generate(#{script := []}, R) -> {{idle, 0, 0}, R}.

%% Settles the random moments of one line of the script.
pick({within, From, Width}, R0) -> {X, R} = rand:uniform_s(Width, R0), {From + X, R};
pick({either, L}, R0) -> {I, R} = rand:uniform_s(length(L), R0), {lists:nth(I, L), R};
pick({many, N, Spec}, R0) -> {L, R} = lists:mapfoldl(fun(_, R1) -> pick(Spec, R1) end, R0, lists:seq(1, N)), {lists:sort(L), R};
pick(T, R0) when is_tuple(T) -> {L, R} = lists:mapfoldl(fun pick/2, R0, tuple_to_list(T)), {list_to_tuple(L), R};
pick(X, R) -> {X, R}.

execute({idle, _, _}, S) -> S;
execute(Op, S = #{ops := Ops, script := [_ | Rest]}) ->
    Pid = eta_run:spawn_op(fun() ->
        %% An app that its user closes ends this process, as a real socket ends.
        try perform(Op) catch
            exit:{shutdown, client_closed} -> exit({shutdown, client_closed});
            C:E:T -> gw_obs:note({crashed, Op, C, E, T})
        end
    end),
    case node_for(Op) of none -> ok; N -> ok = eta_net:place(N, [Pid]) end,
    S#{ops := [Pid | Ops], script := Rest}.

node_for({join, _, _}) -> ?A;
node_for({deploy, _, _}) -> ?A;
node_for({open, {_, _, N, _}, _}) -> N;
node_for({What, N, _}) when What =:= boot; What =:= drain; What =:= knows_both; What =:= copies -> N;
node_for(_) -> none.

perform({world, _, _}) -> gw_stub:world();
perform({boot, N, At}) ->
    process_flag(trap_exit, true),
    wait(At),
    ?RIG:boot(atom_to_binary(N), case N of ?A -> [<<"a@sim">>]; ?B -> [<<"a@sim">>, <<"b@sim">>] end);
perform({join, User, At}) -> wait(At), ?RIG:join(User);
%% One more app of that person, on this node, closed after Stay ms.
perform({open, {User, App, _, Stay}, At}) -> wait(At), gw_obs:note({opens, App, Stay}), ?RIG:open(User, App, Stay);
%% The connection of that app breaks; it comes back at Node after Pause ms.
perform({drop, {App, Node, Pause}, At}) ->
    wait(At),
    drop(App, Node, Pause);
%% The same for everybody, Later ms after each session that rejoins its community: a drain moves the sessions as
%% soon as the last one has.
perform({drop_rejoined, {Node, Pause, Later}, At}) ->
    wait(At),
    gw_obs:put(rejoined, self()),
    [receive rejoined -> gw_stub:pause(Later), [drop(U, Node, Pause) || U <- ?USERS] after 10000 -> ok end || _ <- ?USERS],
    gw_obs:put(rejoined, none);
%% What SIGTERM runs.
perform({drain, _, At}) -> wait(At), ?RIG:drain();
%% An event of the community, or of one account, as the API sends it.
perform({dispatch, N, At}) ->
    wait(At),
    gw_obs:note({sent, N}),
    gw_obs:note({answer, N, short(gw_stub:api_call(<<"guild.dispatch">>, ?RIG:dispatch_body(?GUILD, N)))});
perform({note, N, At}) ->
    wait(At),
    gw_obs:note({sent, N}),
    gw_obs:note({answer, N, short(gw_stub:api_call(<<"presence.dispatch">>, ?RIG:user_body(reader(N), N)))});
%% a is asked for the community, and the API answers it only after Late ms.
perform({slow_load, Late, At}) ->
    wait(At),
    gw_obs:put(slow, {?A, Late}),
    gw_obs:note({load_asked, Late}),
    gw_obs:note({load_answer, gw_stub:api_call(<<"guild.start">>, ?RIG:start_body(?GUILD))});
perform({knows_both, N, _}) ->
    until(fun() -> ?RIG:members() =:= 2 end),
    gw_obs:put({knows_both, N}, true);
%% The deploy script: once both nodes know each other, a drains, and stops after Stop ms.
perform({deploy, Stop, _}) ->
    wait(20000),
    until(fun() -> ?RIG:members() =:= 2 andalso gw_obs:get({knows_both, ?B}, false) end),
    ?RIG:drain_start(),
    gw_stub:pause(Stop),
    gw_obs:note({sigterm, ?A}),
    ?RIG:drain(),
    gw_obs:put(gone, ?A),
    gw_stub:pause(infinity);
perform({kill_once_drained, N, _}) ->
    until(fun() -> gw_obs:get(gone, none) =:= N end),
    eta_net:kill_node(N),
    gw_obs:note({killed, N});
%% The community is changed at these times, first in the API's answers, then by an event.
perform({changes, Times, _}) ->
    [begin
        wait(At),
        G = ?RIG:changed(gw_obs:get(<<"guild">>, none), N),
        gw_obs:put(<<"guild">>, G),
        gw_stub:pause_up_to(5),
        gw_obs:note({sent, N}),
        gw_obs:note({answer, N, short(gw_stub:api_call(<<"guild.dispatch">>, ?RIG:change_body(G, N)))})
     end || {N, At} <- lists:enumerate(Times)],
    gw_obs:note(changes_done);
%% Notes what N's copy of the community holds whenever that changes.
perform({copies, N, Every}) ->
    Now = copy(),
    Now =:= gw_obs:get({copy, N}, none) orelse
        begin gw_obs:put({copy, N}, Now), gw_obs:note({copy, N, Now}) end,
    gw_stub:pause(Every),
    perform({copies, N, Every}).

drop(App, Node, Pause) ->
    case gw_obs:get({app, App}, none) of
        none -> ok;
        {subject, Pid, Tag} -> Pid ! {Tag, {drop, Node, Pause}}
    end.

until(F) -> case F() of true -> ok; _ -> gw_stub:pause(100), until(F) end.

wait(0) -> ok;
wait(At) -> gw_stub:pause(max(0, At - eta_time:monotonic_time(millisecond))).

short({ok, B = <<"{\"ok\":true", _/binary>>}) ->
    case binary:match(B, <<"false">>) of nomatch -> true; _ -> B end;
short(Other) -> Other.

reader(N) -> lists:nth(1 + N rem length(?USERS), ?USERS).

%% {number of the last rename, numbers of the roles added}.
copy() ->
    case ?RIG:copy_here(?GUILD) of
        {true, Json} ->
            Name = case re:run(Json, <<"\"name\":\"E([0-9]+)\"">>, [{capture, [1], binary}]) of
                {match, [X]} -> binary_to_integer(X);
                nomatch -> 0
            end,
            Roles = case re:run(Json, <<"\"id\":\"70000([0-9]+)\"">>, [global, {capture, [1], binary}]) of
                {match, L} -> [binary_to_integer(X) || [X] <- L];
                nomatch -> []
            end,
            {Name, lists:usort(Roles)};
        {false, <<"fork_guild_not_here">>} -> none;
        {false, Why} -> {odd, Why}
    end.

check(_) -> ok.
settle_done(#{config := C}) -> eta_time:monotonic_time(millisecond) > maps:get(until, C).

%% A schedule that eta cut short to shrink it proves nothing: only a finished run is judged.
check_final(_Settled, S = #{config := C}) ->
    case settle_done(S) of
        true ->
            Notes = [W || {_, W} <- gw_obs:all()],
            case [X || X <- Notes, is_tuple(X), element(1, X) =:= crashed] of
                [] -> judge(maps:get(judge, C), Notes, C);
                Crashed -> violation(rig_crashed, Crashed)
            end;
        false -> ok
    end.

%% Everything answered "ok" reached the people it was for, once, with no gap in their numbering,
%% and nothing was refused. Nobody was told that a session is gone, or that the community is unavailable.
%% RESUMED has the number of the last frame. Apps closed before the end ({open, ...}) are not held to the first.
judge(delivery, Notes, #{script := Script}) ->
    Joined = [U || {joined, U, <<"ok">>} <- Notes],
    Stay = [U || U <- Joined, lists:member(U, ?USERS)],
    Acked = [N || {answer, N, true} <- Notes],
    Refused = [{N, W} || {answer, N, W} <- Notes, W =/= true],
    Got = fun(U) -> [binary_to_integer(Id) || {frame, U1, _, E, Id} <- Notes, U1 =:= U,
                                              E =:= <<"FORMAL_EVENT">> orelse E =:= <<"USER_NOTE_UPDATE">>] end,
    Personal = [N || {note, N, _} <- Script],
    Due = fun(U) -> [N || N <- Acked, not lists:member(N, Personal) orelse reader(N) =:= U] end,
    Lost = [{U, L} || U <- Stay, L <- [Due(U) -- Got(U)], L =/= []],
    Twice = [{U, L} || U <- Joined, G <- [Got(U)], L <- [G -- lists:usort(G)], L =/= []],
    Gaps = [{U, Seqs} || U <- Joined, Seqs <- [[Q || {frame, U1, Q, E, _} <- Notes, U1 =:= U, E =/= <<"RESUMED">>]],
                         Seqs =/= [], Seqs =/= lists:seq(hd(Seqs), hd(Seqs) + length(Seqs) - 1)],
    Gone = [U || {invalid, U} <- Notes],
    Unavailable = [U || {frame, U, _, <<"GUILD_DELETE">>, _} <- Notes],
    %% An app that its user closes again within five seconds need not have got in. As the nodes change places, its
    %% sign-in may be held for up to 2 s (socket_pending_identify_retry_*), and after that its session may have to
    %% ask for the community again, up to 2.5 s later (router_retry_high_ms).
    Late = (?USERS ++ [App || {opens, App, Ms} <- Notes, Ms >= 5000]) -- Joined,
    Sent = length([sent || {What, _, _} <- Script, What =:= dispatch orelse What =:= note]),
    if
        Late =/= [] -> violation(rig_not_joined, Late);
        Sent =/= length(Acked) + length(Refused) -> violation(unanswered, {Acked, Refused});
        Lost =/= [] -> violation(lost, Lost);
        Twice =/= [] -> violation(delivered_twice, Twice);
        Gaps =/= [] -> violation(gap, Gaps);
        Gone =/= [] -> violation(session_gone, Gone);
        Unavailable =/= [] -> violation(unavailable, Unavailable);
        Refused =/= [] -> violation(refused, Refused);
        true -> ok
    end;
%% The copy that is left has every change that was answered "ok".
judge(newest_copy, Notes, _) ->
    Acked = [N || {answer, N, true} <- Notes],
    Name = lists:max([0 | [N || N <- Acked, N rem 2 =:= 1]]),
    Roles = [N || N <- Acked, N rem 2 =:= 0],
    Done = lists:member(changes_done, Notes) andalso lists:member({killed, ?A}, Notes),
    case gw_obs:get({copy, ?B}, none) of
        _ when not Done -> violation(rig_unfinished, Acked);
        none -> violation(runs_nowhere, Acked);
        {odd, Why} -> violation(rig_copy, Why);
        {Has, HasRoles} ->
            case Roles -- HasRoles of
                [] when Has >= Name -> ok;
                Missing -> violation(went_back, #{name => {has, Has, answered, Name}, roles_missing => Missing})
            end
    end.

violation(Property, What) -> {violation, #{property => Property, what => What}}.

terminate(S = #{ops := Ops}) ->
    persistent_term:put(gw_last_notes, gw_obs:all()),
    persistent_term:put(gw_last_facts, gw_obs:facts()),
    persistent_term:put(gw_last_finished, settle_done(S)),
    _ = [exit(P, kill) || P <- gw_obs:procs() ++ Ops],
    gw_obs:stop().

labels(#{ops := Ops}) -> maps:from_list([{P, {op, I}} || {I, P} <- lists:enumerate(lists:reverse(Ops))]).
describe_op(Op) -> io_lib:format("~p", [Op]).
