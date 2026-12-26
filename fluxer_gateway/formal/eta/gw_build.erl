%% SPDX-License-Identifier: AGPL-3.0-or-later
%% Rewrites the gateway's compiled modules so that eta decides their schedule, clock and network,
%% and saves them in /work/eta/rewritten. Only what stubs/1 names is replaced; the rest is the
%% gateway's own code.
-module(gw_build).
-export([main/0]).

-define(LIB, "build/dev/erlang/").
-define(OUT, "/work/eta/rewritten/").

%% {Function, Arity, Function in gw_stub}.
stubs('fluxer_gateway@api@http') ->
    [{post, 4, http_post}];
stubs('fluxer_gateway@nats@pool') ->
    [{subscribe_every_slot, 3, nats_subscribe}, {subscribe, 3, nats_subscribe},
     {unsubscribe_all, 1, nats_unsubscribe}, {publish_reply, 2, nats_reply},
     {has_ready_connection, 0, nats_ready}];
stubs('fluxer_gateway@gateway@ws@link') ->
    [{text, 2, wire_text}, {close, 3, wire_close}];
stubs(logging) ->
    [{log, 2, log}];
stubs(_) ->
    [].

main() ->
    Apps = ["fluxer_gateway", "bouncer_proto", "gleam_erlang", "gleam_otp", "gleam_stdlib", "gleam_json",
            "gleam_http", "gleam_crypto", "logging", "envoy", "splitter", "fingerprint"],
    Files = [F || A <- Apps, F <- filelib:wildcard(?LIB ++ A ++ "/ebin/*.beam"),
                  string:find(F, "_test.beam") =:= nomatch,
                  string:find(F, "fluxer_gateway@nif.beam") =:= nomatch]
        ++ [code:which(supervisor), "/work/eta/rig/gw_stub.beam"],
    Self = self(),
    Work = fun(F) -> try rewrite(F) catch C:E:S -> {F, {C, E, S}} end end,
    Pids = [spawn_link(fun() -> Self ! {self(), [Work(F) || F <- Part]} end) || Part <- split(Files, 8)],
    Results = lists:append([receive {P, R} -> R end || P <- Pids]),
    Bad = [R || R = {_, Outcome} <- Results, Outcome =/= ok],
    io:format("~b modules rewritten, ~b failed~n", [length(Results), length(Bad)]),
    [io:format("  ~P~n", [B, 30]) || B <- Bad],
    halt(case Bad of [] -> 0; _ -> 1 end).

split(L, N) -> [[X || {I, X} <- lists:enumerate(L), I rem N =:= K] || K <- lists:seq(0, N - 1)].

rewrite(File) ->
    {ok, Bin} = file:read_file(File),
    {ok, {Mod, [{debug_info, {debug_info_v1, Backend, Data}}]}} = beam_lib:chunks(Bin, [debug_info]),
    {ok, Forms} = Backend:debug_info(erlang_v1, Mod, Data, []),
    Stubs = stubs(Mod),
    [] = [Stub || Stub <- Stubs, not lists:any(fun(F) -> stub_for(F, [Stub]) =/= none end, Forms)],
    Stubbed = lists:append([case stub_for(F, Stubs) of
                                none -> watched(F, Mod);
                                To -> [call_stub(F, To)]
                            end || F <- Forms]),
    Ready = case Mod of gw_stub -> Stubbed; supervisor -> Stubbed; _ -> replace_calls(Stubbed) end,
    Marked = lists:flatmap(
        fun({attribute, L, module, _} = M) -> [M, {attribute, L, eta_transformed, true}]; (F) -> [F] end,
        eta_transform:parse_transform(Ready, [])),
    {ok, Mod, Out, _} = compile:forms(Marked, [debug_info, return_errors, return_warnings, nowarn_unused_function]),
    ok = file:write_file(?OUT ++ atom_to_list(Mod) ++ ".beam", Out),
    {Mod, ok}.

stub_for({function, _, Name, Arity, _}, Stubs) ->
    case [To || {N, A, To} <- Stubs, N =:= Name, A =:= Arity] of [To] -> To; [] -> none end;
stub_for(_, _) -> none.

call_stub({function, L, Name, Arity, _}, To) ->
    Vars = [{var, L, list_to_atom("A" ++ integer_to_list(I))} || I <- lists:seq(1, Arity)],
    {function, L, Name, Arity,
     [{clause, L, Vars, [], [{call, L, {remote, L, {atom, L, gw_stub}, {atom, L, To}}, Vars}]}]}.

%% After these the process may be held up, as by a busy scheduler: eta itself never stops one there.
%% `infra:dispatch/1` looks up a community's process and then sends to it (tyne-chat/tyne#1341). The process that
%% runs `client:connect/1` passes a presence's answer on to the session (tyne-chat/tyne#1370), and the one that
%% runs `ask_resume/4` a session's answer to a client's socket (tyne-chat/tyne#1379).
halts() -> [{'fluxer_gateway@guild@rpc@infra', handle, 1}, {'fluxer_gateway@presence@client', connect, 1},
            {'fluxer_gateway@session@manager@shard', ask_resume, 4}].

%% A function that gw_moves looks at runs as before, and gw_stub:watched/3 writes down what it says.
watched({function, L, Name, Arity, Clauses} = F, Mod) ->
    case lists:member({Mod, Name, Arity}, gw_moves:points() ++ halts()) of
        true ->
            Real = list_to_atom(atom_to_list(Name) ++ " itself"),
            Vars = [{var, L, list_to_atom("A" ++ integer_to_list(I))} || I <- lists:seq(1, Arity)],
            Args = lists:foldr(fun(V, Tail) -> {cons, L, V, Tail} end, {nil, L}, Vars),
            Run = {'fun', L, {clauses, [{clause, L, [], [], [{call, L, {atom, L, Real}, Vars}]}]}},
            [{function, L, Real, Arity, Clauses},
             {function, L, Name, Arity,
              [{clause, L, Vars, [], [{call, L, {remote, L, {atom, L, gw_stub}, {atom, L, watched}},
                                       [erl_parse:abstract({Mod, Name, Arity}, L), Args, Run]}]}]}];
        false -> [F]
    end;
watched(F, _) -> [F].

%% erpc:multicall and rpc:multicall are the two calls that eta's network refuses. Reading another
%% process waits for the real VM. unique_integer and phash2 differ between two runs of one seed.
replace_calls({call, L, {remote, L2, {atom, L3, M}, {atom, L4, multicall}}, Args}) when M =:= erpc; M =:= rpc ->
    to_stub(L, L2, L3, L4, list_to_atom(atom_to_list(M) ++ "_multicall"), Args);
replace_calls({call, L, {remote, L2, {atom, L3, erlang}, {atom, L4, F}}, Args})
        when F =:= process_info; F =:= unique_integer; F =:= phash2 ->
    to_stub(L, L2, L3, L4, F, Args);
replace_calls(T) when is_tuple(T) -> list_to_tuple(replace_calls(tuple_to_list(T)));
replace_calls([H | T]) -> [replace_calls(H) | replace_calls(T)];
replace_calls(X) -> X.

to_stub(L, L2, L3, L4, F, Args) ->
    {call, L, {remote, L2, {atom, L3, gw_stub}, {atom, L4, F}}, replace_calls(Args)}.
