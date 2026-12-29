%% SPDX-License-Identifier: AGPL-3.0-or-later
%% Loads the rewritten gateway and runs one scenario under many seeds, or one seed step by step.
-module(gw_run).
-export([main/2, scenario/1, owners/1]).

-define(REWRITTEN, "/work/eta/rewritten/").

%% The people and the community are on a; b starts at 20 s and counts as a member 10 s later.
%% One thing at a time: with hundreds of events a seed does not always repeat (README.md).

%% One account event within 120 ms of the drain, as the account's presence moves (tyne-chat/tyne#1342).
scenario("account_event") ->
    #{guild => 2000000002, users => [1002], judge => delivery, until => 60000,
      script => [{boot, 'a@sim', 0}, {join, 1002, 14000}, {boot, 'b@sim', 20000},
                 {drain, 'a@sim', 36725}, {note, 105, {within, 36725, 120}}]};
%% Events of a community that moves as b joins: from the moment the nodes count each other, one before the
%% other (tyne-chat/tyne#1163), until it has moved.
scenario("community_join") ->
    #{guild => 2000000003, judge => delivery, until => 55000,
      script => [{boot, 'a@sim', 0}, {join, 1001, 14000}, {join, 1002, 14000}, {boot, 'b@sim', 20000}
                 | [{dispatch, N, {within, 29900, 2400}} || N <- lists:seq(1, 6)]]};
%% The same within 20 ms of the move, so that events cross with it (tyne-chat/tyne#1341).
scenario("crossing") ->
    #{guild => 2000000003, judge => delivery, until => 55000,
      script => [{boot, 'a@sim', 0}, {join, 1001, 14000}, {join, 1002, 14000}, {boot, 'b@sim', 20000}
                 | [{dispatch, N, {within, 31985, 40}} || N <- lists:seq(1, 6)]]};
%% The same as a drains, with events of both accounts.
scenario("drain") ->
    #{guild => 2000000002, judge => delivery, until => 55000,
      script => [{boot, 'a@sim', 0}, {join, 1001, 14000}, {join, 1002, 14000}, {boot, 'b@sim', 20000},
                 {drain, 'a@sim', {within, 36000, 1000}}]
                ++ [{dispatch, N, {within, 35900, 1300}} || N <- lists:seq(1, 6)]
                ++ [{note, N, {within, 35900, 1300}} || N <- lists:seq(101, 104)]};
%% Two accounts, one that moves as b joins and one that moves as a drains, whose people open and close more
%% apps meanwhile, on either node (tyne-chat/tyne#1370).
scenario("apps") ->
    #{guild => 2000000002, judge => delivery, until => 55000,
      script => [{boot, 'a@sim', 0}, {join, 1001, 14000}, {join, 1002, 14000}, {boot, 'b@sim', 20000},
                 {drain, 'a@sim', {within, 36000, 1000}}]
                ++ [{open, {U, U * 10 + N, Node, {within, 0, 6000}}, {within, From, Width}}
                    || U <- [1001, 1002], {N, Node, From, Width} <- [{1, 'a@sim', 29500, 3000}, {2, 'b@sim', 30500, 2500},
                                                                     {3, 'a@sim', 34500, 1500}, {4, 'b@sim', 35900, 1300}]]
                ++ [{note, N, {within, 29900, 2500}} || N <- lists:seq(101, 104)]
                ++ [{note, N, {within, 35900, 1300}} || N <- lists:seq(105, 108)]};
%% People whose connection breaks again and again, and who come back with RESUME, at either node, while their
%% sessions move: some as b joins, before the community, and the others behind it as a drains (tyne-chat/tyne#1378,
%% tyne-chat/tyne#1379). None breaks in the three seconds after a drain has moved them: the next RESUME would hide
%% what went wrong with the last one.
scenario("resume") ->
    #{guild => 2000000002, judge => delivery, until => 55000,
      script => [{boot, 'a@sim', 0}, {join, 1001, 14000}, {join, 1002, 14000}, {boot, 'b@sim', 20000},
                 {drain, 'a@sim', {within, 36000, 1000}}]
                ++ [{drop, {U, {either, ['a@sim', 'b@sim']}, {within, 0, 300}}, {within, From, Width}}
                    || U <- [1001, 1002], {From, Width} <- [{31800, 1200}, {36000, 900}], _ <- lists:seq(1, 4)]
                ++ [{drop_rejoined, {{either, ['a@sim', 'b@sim']}, {within, 0, 10}, {within, 0, 25}}, 36000}]
                ++ [{dispatch, N, {within, 31800, 1200}} || N <- lists:seq(1, 3)]
                ++ [{dispatch, N, {within, 36000, 3000}} || N <- lists:seq(4, 8)]};
%% a loads the community for up to 20 s while b joins and the deploy goes on (tyne-chat/tyne#1340).
scenario("slow_load") ->
    #{guild => 2000000003, judge => newest_copy, until => 110000,
      script => [{boot, 'a@sim', 0}, {slow_load, {within, 0, 20000}, {within, 19500, 10000}},
                 {boot, 'b@sim', 20000}, {knows_both, 'b@sim', 0}, {deploy, {within, 1000, 20000}, 0},
                 {changes, {many, 8, {within, 30000, 15000}}, 0}, {kill_once_drained, 'a@sim', 0},
                 {copies, 'a@sim', 100}, {copies, 'b@sim', 100}]}.

%% main("slow_load", "100"): seeds 1 to 100. "501-600": those. "=7": seed 7, told.
main(Name, Which) ->
    setup(),
    Config = scenario(Name),
    halt(case [list_to_integer(N) || N <- string:lexemes(Which, "=-")] of
        [Seed] when hd(Which) =:= $= -> story(Name, Config, Seed);
        [Last] -> sweep(Name, Config, lists:seq(1, Last));
        [First, Last] -> sweep(Name, Config, lists:seq(First, Last))
    end).

setup() ->
    logger:set_primary_config(level, none),
    persistent_term:put(gw_log, true),
    {ok, _} = application:ensure_all_started(eta),
    Names = [filename:basename(F, ".beam") || F <- filelib:wildcard(?REWRITTEN ++ "*.beam")],
    Mods = [list_to_atom(N) || N <- Names],
    _ = code:unstick_mod(supervisor),
    code:purge(supervisor),
    {ok, Supervisor} = file:read_file(?REWRITTEN ++ "supervisor.beam"),
    {module, supervisor} = code:load_binary(supervisor, ?REWRITTEN ++ "supervisor.beam", Supervisor),
    [{module, _} = code:ensure_loaded(M) || M <- Mods],
    ok = eta_sched:instrumented(Mods),
    %% Loading a module during a run asks the code server, which answers in real time.
    [{module, _} = code:ensure_loaded(list_to_atom(filename:basename(F, ".beam")))
        || Folder <- ["/work/eta/ebin/", "/work/eta/rig/"], F <- filelib:wildcard(Folder ++ "*.beam")],
    _ = [application:load(A) || A <- [fluxer_gateway, gleam_stdlib, gleam_erlang, gleam_otp, gleam_json, logging]],
    <<"Ok(Nil)">> = 'support@eta_rig':load_nif().

run(Config, Seed) ->
    eta_run:run(gw_sut, #{
        seed => Seed, config => Config, max_ops => 40, log => false,
        max_steps => 200000, settle_steps => 400000, step_timeout => 5000,
        net => #{policy => #{delay_p => 0.3, max_delay => 20}},
        preload => [fluxer_gateway, gleam_stdlib, gleam_erlang, gleam_otp, gleam_json, logging, stdlib, kernel, crypto]}).

%% A run that ended before its time was not judged.
outcome(#{outcome := ok}) ->
    case persistent_term:get(gw_last_finished) of true -> ok; false -> unfinished end;
outcome(#{outcome := Other}) -> Other.

%% A run in which something left eta's control cannot be repeated from its seed.
flags(R) ->
    S = maps:get(sched, R),
    lists:sum([maps:get(K, S) || K <- [ran_on, adopted_late, outside_calls, timeouts]]).

kind({violation, #{property := P}}) -> P;
kind(Other) -> Other.

sweep(Name, Config, Seeds) ->
    T0 = erlang:monotonic_time(millisecond),
    Rs = [begin
        R = run(Config, Seed),
        Outcome = outcome(R),
        Outcome =:= ok orelse failed(Seed, Outcome),
        put(traces, [{Seed, traced(Config), accounts(), sessions()} | case get(traces) of undefined -> []; L -> L end]),
        {kind(Outcome), flags(R), blind(Config)}
     end || Seed <- Seeds],
    Kinds = [K || {K, _, _} <- Rs],
    save(Name, lists:reverse(get(traces))),
    Failed = length([K || K <- Kinds, K =/= ok]),
    io:format("~s: ~b seeds in ~b s, ~b failed ~0p, ~b not repeatable~n",
        [Name, length(Rs), (erlang:monotonic_time(millisecond) - T0) div 1000, Failed,
         [{K, length([1 || X <- Kinds, X =:= K])} || K <- lists:usort(Kinds)], length([1 || {_, F, _} <- Rs, F > 0])]),
    Blind = [Fact || Fact <- element(3, hd(Rs)), lists:all(fun({_, _, Lacks}) -> lists:member(Fact, Lacks) end, Rs)],
    Blind =:= [] orelse io:format("~s: no recording says ~0p, so the recorded moves show nothing about events~n", [Name, Blind]),
    case {Failed, Blind} of {0, []} -> 0; _ -> 1 end.

%% What this run's facts lack of those that every event of a community leaves. For four days a mistake in gw_stub
%% kept two of them out, and all recorded moves passed (tyne-chat/tyne#1458).
blind(#{script := Script}) ->
    Sent = [x || Step <- Script, lists:member(element(1, Step), [dispatch, changes])],
    Seen = [element(1, F) || {_, _, _, _, F} <- persistent_term:get(gw_last_facts)],
    [Kind || Sent =/= [], Kind <- [asked, run, ran, take], not lists:member(Kind, Seen)].

traced(Config) ->
    gw_trace:trace(persistent_term:get(gw_last_facts), maps:get(guild, Config), {'a@sim', 'b@sim'},
        maps:get(users, Config, case maps:get(judge, Config) of delivery -> [1001, 1002]; _ -> [] end)).

accounts() -> gw_accounts:traces(persistent_term:get(gw_last_facts), {'a@sim', 'b@sim'}).
sessions() -> gw_sessions:traces(persistent_term:get(gw_last_facts), {'a@sim', 'b@sim'}).

save(Name, Traces) ->
    save(Name, gw_trace, [{Seed, T} || {Seed, T, _, _} <- Traces]),
    save(Name ++ "/accounts", gw_accounts, [{Seed, T} || {Seed, _, Ts, _} <- Traces, T <- Ts]),
    save(Name ++ "/sessions", gw_sessions, [{Seed, T} || {Seed, _, _, Ts} <- Traces, T <- Ts]).
save(Name, By, Traces) ->
    Folder = "/work/traces/" ++ Name ++ "/",
    ok = filelib:ensure_dir(Folder),
    ok = file:write_file(Folder ++ "Traces.tla", By:module([T || {_, T} <- Traces])),
    ok = file:write_file(Folder ++ "traces.txt", [io_lib:format("trace ~b: seed ~b, ~s~n", [I, Seed, By:text(T)])
        || {I, {Seed, T}} <- lists:enumerate(Traces)]).

%% The first failure is told at once: the same seed may well pass the next time (README.md).
failed(Seed, Outcome) ->
    io:format("  seed ~b: ~0p~n", [Seed, Outcome]),
    get(told) =:= true orelse tell(),
    put(told, true).

tell() ->
    [io:format("~8b ~0p~n", [T, N]) || {T, N} <- persistent_term:get(gw_last_notes),
        not (is_tuple(N) andalso element(1, N) =:= log andalso element(3, N) =:= http)].

story(Name, Config, Seed) ->
    R = run(Config, Seed),
    save(Name, [{Seed, traced(Config), accounts(), sessions()}]),
    tell(),
    io:format("seed ~b: ~0p~n", [Seed, outcome(R)]),
    case outcome(R) of ok -> 0; _ -> 1 end.

%% Which node owns a community or an account once both are up: to choose ids for a scenario.
owners(Ids) ->
    Nodes = [{node, 'a@sim'}, {node, 'b@sim'}],
    [{Id, 'fluxer_gateway@cluster@rendezvous':select(Id, Nodes)} || Id <- Ids].
