%% SPDX-License-Identifier: AGPL-3.0-or-later
%% Turns the facts of gw_moves into a trace for tla/AccountTrace.tla: how one account's sessions and
%% presence moved. The facts are as in gw_trace.
-module(gw_accounts).
-export([traces/2, traces/4, module/1, text/1]).

%% One trace for each account that had an app open, on the old node at the start or on either since. It
%% begins just before the new node's first fact, at a moment at which all sessions are connected, and ends a
%% second after the old node was gone (End), at the next such moment. Slack: by how much the times of two
%% nodes may differ.
traces(Facts, Nodes) -> traces(Facts, Nodes, infinity, 0).
traces(Facts0, {Old, New}, End, Slack) ->
    Facts = lists:sort([{T1, T0, Ms, Where, F} || {T0, T1, Ms, Where, F} <- Facts0]),
    Who = maps:from_list([{Pid, U} || {_, _, _, {_, Pid}, {account, F}} <- Facts, U <- case F of
        {session, X, _, _} -> [X]; {born, X, _} -> [X]; _ -> [] end]),
    Of = lists:foldr(fun(Fact = {_, _, _, Where, F}, Acc) ->
        case whose(F, Where, Who) of
            none -> Acc;
            everybody -> maps:map(fun(_, L) -> [Fact | L] end, Acc);
            U -> Acc#{U => [Fact | maps:get(U, Acc, [])]}
        end
    end, #{U => [] || U <- maps:values(Who)}, Facts),
    [First | _] = [T || {T, _, _, {N, _}, _} <- Facts, N =:= New],
    [trace(U, L, {Old, New}, {First, End}, Slack) || {U, All} <- lists:sort(maps:to_list(Of)),
        L <- [until(All, End, nobody(), [])], [] =/= [x || {T, _, _, _, {account, {hears, _}}} <- L, T >= First]].

whose({account, {table, _}}, _, _) -> everybody;
whose({account, {session, U, _, _}}, _, _) -> U;
whose({account, F}, _, _) when element(1, F) =:= born; element(1, F) =:= starts; element(1, F) =:= offered;
                               element(1, F) =:= asked; element(1, F) =:= found -> element(2, F);
whose({account, _}, {_, Pid}, Who) -> maps:get(Pid, Who, none);
whose({frame, User, _}, _, _) -> User;
whose(_, _, _) -> none.

trace(U, Facts, {Old, New}, {First, End}, Slack) ->
    {Before, After, #{entries := Entries, presence := P}} = start(Facts, First),
    Apps = maps:from_list(lists:foldl(fun(S, L) -> [{S, "s" ++ integer_to_list(length(L) + 1)} | L] end, [],
        lists:uniq(lists:sort(maps:keys(Entries)) ++ [S || {_, _, _, _, {account, {session, _, S, _}}} <- After]))),
    Born = [Pid || {_, _, _, {_, Pid}, {account, {born, _, _}}} <- After],
    Asked = [K || {_, _, _, _, {account, {asked, _, K}}} <- After],
    S0 = #{user => U, old => Old, new => New, stop => End, apps => Apps,
           sessions => #{Pid => {S, N} || {_, _, _, {N, Pid}, {account, {session, _, S, _}}} <- Facts},
           presences => maps:from_list([{P, 1} | lists:zip(Born, lists:seq(2, length(Born) + 1))]),
           monitors => monitors(Facts),
           %% An event that was sent twice cannot be told from its double.
           twice => Asked -- lists:usort(Asked), events => #{}, asking => #{}, left => [], gone => [], views => #{Old => 0, New => 0}},
    {Lines, #{events := Events}} = lists:foldl(fun({T1, T0, Ms, Where, F}, {Acc, S}) ->
        {Found, S1} = line(F, Where, T1, S),
        N = case Where of {Node, _} -> Node; person -> person end,
        %% These are over only as the call returns.
        Late = fun(#{o := O}) -> lists:member(O, ["goes", "ends", "found"]) end,
        {[{{case Late(L) of true -> T1; false -> T0 end, T1}, Ms, N, L} || L <- Found] ++ Acc, S1}
    end, {[], S0}, After),
    %% A session writes down that it closes before its process ends, which is at the latest when a presence
    %% takes its end.
    Ends = [{{A, R}, T} || {{T, _}, _, _, #{o := "takes", k := "down", s := A, r := R, how := "closed"}} <- lists:sort(Lines)],
    Until = fun({{T0, T1}, Ms, N, L = #{o := "closes", s := A, r := R}}) ->
                   {{T0, max(T1, proplists:get_value({A, R}, Ends, T1))}, Ms, N, L};
               (L) -> L end,
    #{account => U, before => length(Before), join => owner(U, [Old, New]) =:= New,
      old => [maps:get(S, Apps) || S <- maps:keys(Entries)], apps => maps:values(Apps), presences => length(Born) + 2,
      events => maps:values(Events),
      %% How often the person got each event; only for who has one app.
      got => case [x || {_, _, _, person, {frame, _, _}} <- Facts] of
          [_ | _] when map_size(Apps) =:= 1 ->
              [{E, length([x || {_, _, _, person, {frame, _, K1}} <- After, K1 =:= K])} || {K, E} <- lists:sort(maps:to_list(Events))];
          _ -> none end,
      lines => gw_trace:ordered(lists:sort(lists:map(Until, Lines)), Slack)}.

%% The last moment before First at which every session that was opened has been answered by the presence, and
%% the presence keeps none that has ended.
start(Facts, First) -> start(Facts, First, [], nobody(), none).
start([Fact = {T, _, _, _, _} | Rest], First, Before, S, Best) when T < First ->
    S1 = #{waiting := W, lost := Lost} = next(Fact, S),
    Now = [Fact | Before],
    start(Rest, First, Now, S1, case {W, Lost} of {[], []} -> {lists:reverse(Now), Rest, S1}; _ -> Best end);
start(Facts, _, [], S, none) -> {[], Facts, S};
start(_, _, _, _, Best) when Best =/= none -> Best.

%% The facts up to the moment at which a trace ends.
until([Fact = {T, _, _, _, _} | Rest], End, S = #{waiting := W}, Acc) when End =:= infinity; T =< End + 1000000000; W =/= [] ->
    until(Rest, End, next(Fact, S), [Fact | Acc]);
until(_, _, _, Acc) -> lists:reverse(Acc).

%% waiting: sessions that have not had an answer yet. lost: those among the presence's entries that have ended,
%% and how. timers: how many times it will still be told to forget them; only the last time counts.
nobody() -> #{waiting => [], entries => #{}, presence => none, monitors => #{}, lost => [], timers => 0}.
next({_, _, _, {_, Pid}, {account, F}}, S = #{waiting := W, entries := Es, presence := P, monitors := Ms, lost := Lost, timers := Timers}) ->
    Known = fun(L) -> maps:merge(Ms, #{{Pid, M} => E || {E, M} <- L}) end,
    Gone = fun({Id, SessionPid}) ->
        case Es of
            #{Id := SessionPid} when Pid =:= P -> S#{entries := maps:remove(Id, Es), lost := lists:keydelete(Id, 1, Lost)};
            _ -> S
        end
    end,
    case F of
        {session, _, _, none} -> S#{waiting := [Pid | W]};
        {hears, {answer, _}} -> S#{waiting := lists:delete(Pid, W)};
        closes -> S#{waiting := lists:delete(Pid, W)};
        {born, _, L} -> S#{presence := Pid, entries := maps:from_list([E || {E, _} <- L]), monitors := Known(L), lost := [], timers := 0};
        {takes, {connect, E = {Id, SessionPid}, M}} ->
            Forgotten = [X || {X, unreachable} <- Lost],
            S#{entries := (maps:without(Forgotten, Es))#{Id => SessionPid}, monitors := Known([{E, M}]),
               lost := [L || L = {X, How} <- Lost, How =/= unreachable, X =/= Id]};
        {takes, {repoint, E = {Id, SessionPid}, M}} -> S#{entries := Es#{Id => SessionPid}, monitors := Known([{E, M}])};
        {takes, {adopt, L}} ->
            Live = maps:without([X || {X, _} <- Lost], Es),
            S#{entries := maps:merge(Es, maps:merge(maps:from_list([E || {E, _} <- L]), Live)), monitors := Known(L),
               lost := [X || X = {Id, _} <- Lost, not lists:any(fun({{Id1, _}, _}) -> Id1 =:= Id end, L)]};
        {takes, {disconnect, E}} -> Gone(E);
        {takes, {down, M, closed}} -> Gone(maps:get({Pid, M}, Ms, {none, none}));
        {takes, {down, M, How}} ->
            {Id, SessionPid} = maps:get({Pid, M}, Ms, {none, none}),
            case Es of
                #{Id := SessionPid} when Pid =:= P -> S#{lost := lists:keystore(Id, 1, Lost, {Id, How}), timers := Timers + 1};
                _ -> S
            end;
        {takes, forgets} when Pid =:= P, Timers > 1 -> S#{timers := Timers - 1};
        {takes, forgets} when Pid =:= P -> S#{entries := maps:without([X || {X, _} <- Lost], Es), lost := [], timers := 0};
        _ -> S
    end;
next(_, S) -> S.

monitors(Facts) ->
    maps:from_list([{{Pid, M}, E} || {_, _, _, {_, Pid}, {account, F}} <- Facts, {E, M} <- case F of
        {born, _, L} -> L;
        {takes, {adopt, L}} -> L;
        {takes, {What, E, M}} when What =:= connect; What =:= repoint -> [{E, M}];
        _ -> [] end]).

%% presence/route.gleam (`pick`): whose an account is among these nodes.
owner(U, Nodes) ->
    Slot = erlang:phash2(U, 65536),
    {_, N} = lists:max([{erlang:phash2({N, Slot}, 4294967296), N} || N <- Nodes]),
    N.

line({account, F}, Where = {N, Pid}, T, S = #{old := Old, new := New, stop := Stop, apps := Apps, events := Events, gone := Gone, left := Left}) ->
    Over = T > Stop,
    App = fun(Id) -> maps:get(Id, Apps) end,
    Session = fun(SessionPid) -> #{sessions := #{SessionPid := {Id, On}}} = S, {App(Id), role(On, S)} end,
    P = fun(PresencePid) -> maps:get(PresencePid, maps:get(presences, S)) end,
    One = fun(L) -> {[L], S} end,
    case F of
        {table, Nodes} when not Over -> table(Nodes, N, S);
        {session, _, Id, Link} when N =:= New ->
            case [x || {Id1, On} <- maps:values(maps:get(sessions, S)), Id1 =:= Id, On =:= Old] of
                [] -> One(#{o => "opens", s => App(Id), r => "N"});
                _ -> One(#{o => "arrives", s => App(Id), p => case Link of none -> 0; _ -> P(Link) end})
            end;
        {session, _, Id, _} -> One(#{o => "opens", s => App(Id), r => "O"});
        {hears, resumes} -> {A, R} = Session(Pid), {[#{o => "resumes", s => A, r => R} || not lists:member(Pid, Left)], S};
        {hears, Heard} -> {A, R} = Session(Pid), {heard(Heard, A, R, P, S), S};
        leaves -> {A, _} = Session(Pid), {[#{o => "leaves", s => A}], S#{left := [Pid | Left]}};
        goes -> {A, _} = Session(Pid), {[#{o => "goes", s => A}], S#{gone := [Pid | Gone]}};
        closes -> {A, R} = Session(Pid), {[#{o => "closes", s => A, r => R} || not lists:member(Pid, Gone)], S};
        {starts, _, New1} -> One(#{o => "starts", n => side(N, S), p => P(New1)});
        {offered, _, refused} -> One(#{o => "refused"});
        {offered, _, {How, Other}} -> One(#{o => atom_to_list(How), p => P(Other)});
        {takes, {down, _, _}} when Over -> {[], S};
        {takes, Taken} -> {taken(Taken, Pid, P, Session, S), S};
        What when What =:= moves; What =:= ends -> One(#{o => atom_to_list(What), p => P(Pid)});
        {asked, _, K} when not Over ->
            #{twice := Twice, asking := Asking} = S,
            case lists:member(K, Twice) of
                true -> {[], S};
                false ->
                    E = "e" ++ integer_to_list(map_size(Events) + 1),
                    {[#{o => "asked", e => E, n => side(N, S)}], S#{events := Events#{K => E}, asking := Asking#{Where => E}}}
            end;
        {found, _, Found} ->
            case S of
                #{asking := Asking = #{Where := E}} ->
                    {[case Found of
                        failed -> gw_trace:other(E, found, Found);
                        _ -> #{o => "found", e => E, ps => [P(X) || X <- Found]}
                    end], S#{asking := maps:remove(Where, Asking)}};
                _ -> {[], S}
            end;
        _ -> {[], S}
    end;
line(_, _, _, S) -> {[], S}.

side(N, #{old := N}) -> "A";
side(_, _) -> "B".
role(N, #{old := N}) -> "O";
role(_, _) -> "N".

%% 1: the node's table has both nodes. 2: the old one no more, as it leaves.
table(Nodes, N, S = #{user := U, old := Old, new := New, views := Views}) ->
    #{N := Was} = Views,
    Now = case {lists:member(Old, Nodes), lists:member(New, Nodes)} of {true, true} -> 1; {false, true} -> 2; _ -> 0 end,
    if
        Now =:= Was; Was =:= 0, Now =:= 2, N =:= New -> {[], S};
        true -> {[#{o => "table", n => side(N, S), v => Now, own => side(owner(U, Nodes), S)}], S#{views := Views#{N := Now}}}
    end.

%% What a session's process took: from a presence, or (relayed) from the old process.
heard({relayed, resumes}, A, R, _, _) -> [#{o => "resumes", s => A, r => R}];
heard({relayed, H}, A, _, _, S) -> [L#{o => "relayed", s => A} || L <- message(H, S)];
heard({done, Kept}, A, _, _, _) -> [#{o => "relayed", s => A, k => "done", kept => Kept}];
heard({answer, none}, A, R, _, _) -> [gw_trace:other(A ++ R, answer, none)];
heard({answer, From}, A, R, P, _) -> [#{o => "answer", s => A, r => R, p => P(From)}];
heard({down, From}, A, R, P, #{presences := Ps}) -> [#{o => "hears", on => A, r => R, k => "down", p => P(From)} || is_map_key(From, Ps)];
heard({rebound, Kept}, A, R, _, _) -> [#{o => "hears", on => A, r => R, k => "rebound", kept => Kept}];
heard(H, A, R, _, S) -> [L#{o => "hears", on => A, r => R} || L <- message(H, S)].
message(moved, _) -> [#{k => "moved"}];
message({event, K}, #{events := Events}) -> [#{k => "ev", e => maps:get(K, Events)} || is_map_key(K, Events)];
message(_, _) -> [].

%% What a presence took.
taken(Taken, Pid, P, Session, S = #{monitors := Monitors}) ->
    L = #{o => "takes", p => P(Pid)},
    case Taken of
        {connect, {_, From}, _} -> {A, R} = Session(From), [L#{k => "connect", s => A, r => R}];
        {repoint, {_, To}, _} -> {A, _} = Session(To), [L#{k => "repoint", s => A}];
        {disconnect, {_, From}} -> {A, R} = Session(From), [L#{k => "disconnect", s => A, r => R}];
        {down, M, How} ->
            #{{Pid, M} := {_, From}} = Monitors,
            {A, R} = Session(From),
            [L#{k => "down", s => A, r => R, how => case How of closed -> "closed"; handed_off -> "handed"; unreachable -> "lost" end}];
        {adopt, _} -> [L#{k => "adopt"}];
        {moved, To} -> [#{o => "moved", p => P(Pid), to => case To of none -> 0; _ -> P(To) end}];
        {event, _} -> [maps:merge(L, M) || M <- message(Taken, S)];
        _ -> [#{o => atom_to_list(Taken), p => P(Pid)}]
    end.

%% For people.
text(#{account := U, join := Join, old := Olds, lines := Lines}) ->
    [io_lib:format("account ~b, which moves at the ~s; its apps on the old node at the start: ~s~n",
        [U, case Join of true -> join; false -> drain end, case Olds of [] -> "none"; _ -> lists:join(", ", Olds) end]) |
        [io_lib:format("~5b ~8b ms  ~s~n", [I, Ms, says(R)]) || {I, {Ms, R}} <- lists:enumerate(Lines)]].
says(#{o := "table", n := N, v := V, own := Own}) -> [N, element(V + 1, {" is alone", " knows both nodes", " counts A out"}), ": the account is ", Own, "'s"];
says(#{o := "opens", s := A, r := R}) -> [A, " is opened on ", on(R)];
says(#{o := "arrives", s := A, p := 0}) -> [A, " arrives on B, without a presence"];
says(#{o := "arrives", s := A, p := P}) -> [A, " arrives on B, connected to ", presence(P)];
says(#{o := "leaves", s := A}) -> [A, "'s old process is leaving"];
says(#{o := "goes", s := A}) -> [A, "'s old process ends"];
says(#{o := "resumes", s := A, r := R}) -> [A, " on ", on(R), " takes RESUME"];
says(#{o := "closes", s := A, r := R}) -> [A, " is closed on ", on(R)];
says(R = #{o := "hears", on := A, r := On}) -> [A, " on ", on(On), " gets ", what(R)];
says(R = #{o := "relayed", s := A}) -> [A, " on B gets ", what(R), " from its old process"];
says(#{o := "answer", s := A, r := R, p := P}) -> [A, " on ", on(R), " gets an answer: ", presence(P)];
says(#{o := "starts", n := N, p := P}) -> [presence(P), " starts on ", N];
says(R = #{o := "takes", p := P}) -> [presence(P), " takes ", what(R)];
says(#{o := "refused"}) -> "a presence that wants to move is refused";
says(#{o := "meets", p := P}) -> ["a presence that wants to move meets ", presence(P)];
says(#{o := "handed", p := P}) -> [presence(P), " starts, from a presence that moves"];
says(#{o := "moved", p := P, to := 0}) -> [presence(P), " has not moved"];
says(#{o := "moved", p := P, to := To}) -> [presence(P), " has moved to ", presence(To)];
says(#{o := "asked", e := E, n := N}) -> [E, " enters at ", N];
says(#{o := "found", e := E, ps := []}) -> [E, " finds no presence"];
says(#{o := "found", e := E, ps := Ps}) -> [E, " goes to ", lists:join(" and ", [presence(P) || P <- Ps])];
says(#{o := "other", text := T}) -> ["not in the model: ", T];
says(#{o := O, p := P}) -> [presence(P), " ", O].
on("O") -> "A";
on("N") -> "B".
presence(P) -> ["presence ", integer_to_list(P)].
what(#{k := "ev", e := E}) -> E;
what(#{k := "moved"}) -> "the news that its presence has moved";
what(#{k := "done", kept := true}) -> "the end of the move, its presence knows it";
what(#{k := "done"}) -> "the end of the move, its presence does not know it";
what(#{k := "rebound", kept := Kept}) -> ["the presence's answer: ", atom_to_list(Kept)];
what(#{k := "down", p := P, o := "hears"}) -> ["the end of ", presence(P)];
what(#{k := "down", s := A, r := R, how := "lost"}) -> ["the news that ", A, " on ", on(R), " had ended before it was watched"];
what(#{k := "down", s := A, r := R}) -> ["the end of ", A, " on ", on(R)];
what(#{k := "disconnect", s := A, r := R}) -> ["the sign-off of ", A, " on ", on(R)];
what(#{k := "connect", s := A, r := R}) -> [A, " on ", on(R)];
what(#{k := "repoint", s := A}) -> ["the news that ", A, " has moved"];
what(#{k := "adopt"}) -> "over from another presence".

%% The TLA+ module with these traces.
module(Traces) ->
    Most = fun(K) -> case lists:append([maps:get(K, T) || T <- Traces]) of [] -> []; L -> lists:usort(L) end end,
    ["---- MODULE Traces ----\n\\* Written by formal/trace/gw_accounts.erl for AccountTrace.tla.\nEXTENDS Integers\n",
     "TracedEvents == ", gw_trace:set(Most(events)), "\nTracedSessions == ", gw_trace:set(Most(apps)),
     "\nTracedPresences == ", integer_to_list(lists:max([1 | [N || #{presences := N} <- Traces]])),
     "\nTraces == <<",
     lists:join(",", [["\n[join |-> ", gw_trace:value(Join), ", old |-> ", gw_trace:set(Olds), ", got |-> ", got(Got), ", lines |-> <<",
        lists:join(",", [["\n  ", gw_trace:record(R)] || {_, R} <- Lines]), ">>]"]
        || #{join := Join, old := Olds, got := Got, lines := Lines} <- Traces]),
     ">>\n====\n"].
got([_ | _] = L) -> ["[", lists:join(", ", [[E, " |-> ", integer_to_list(N)] || {E, N} <- L]), "]"];
got(_) -> "<<>>".
