%% SPDX-License-Identifier: AGPL-3.0-or-later
%% Writes down the facts of gw_moves on a real gateway node, with Erlang's own tracing: the gateway is not
%% changed. Started inside the node before the gateway, by ERL_AFLAGS="-pa FOLDER -run gw_watch start FOLDER".
%% Each node writes one file to the folder, which all nodes of a cluster share. `moves` reads them
%% afterwards. The nodes must run on one host: their times are compared.
-module(gw_watch).
-export([start/1, moves/1]).

-define(FLAGS, [call, arity, strict_monotonic_timestamp]).
%% Two nodes' times agree to within this, in ns.
-define(SLACK, 200000).

start([Folder]) ->
    Caller = self(),
    {Watcher, Ref} = spawn_monitor(fun() -> watch(Folder, Caller) end),
    receive
        {Watcher, ready} -> demonitor(Ref, [flush]), ok;
        {'DOWN', Ref, process, _, Why} -> io:format(standard_error, "gw_watch: not watching: ~0p~n", [Why])
    end.

watch(Folder, Caller) ->
    process_flag(priority, high),
    ok = filelib:ensure_path(Folder ++ "/communities"),
    Name = Folder ++ "/" ++ integer_to_list(os:system_time(millisecond)) ++ ".facts",
    {ok, File} = file:open(Name, [append, raw, binary]),
    write(File, {node, node()}),
    clock(File),
    Session = trace:session_create(gw_watch, self(), []),
    lists:foreach(fun({M, _, _} = Point) ->
        {module, M} = code:ensure_loaded(M),
        1 = trace:function(Session, Point, wanted(Point), [local])
    end, gw_moves:points()),
    _ = trace:process(Session, all, true, ?FLAGS),
    Caller ! {self(), ready},
    %% Tracing ends when nobody holds the session any more.
    loop(#{session => Session, file => File, folder => Folder, calls => #{}, ended => [], views => #{}, communities => #{}}).

%% The arguments that a point's facts need, and its result if they need that: not the state of a process,
%% which is large.
wanted({'fluxer_gateway@session@server', arrive, 2}) ->
    [{['$1', '$2'], [], [{message, [{{state, {element, 2, '$1'}, none, {element, 4, '$1'}}}, '$2']}]}];
wanted({_, F, 2}) when F =:= private; F =:= step; F =:= resume_reply; F =:= outbox -> [{['_', '$1'], [], [{message, [none, '$1']}]}];
wanted({_, pass, 3}) -> [{['_', '_', '$1'], [], [{message, [none, none, '$1']}]}];
wanted({_, F, 1}) when F =:= stop; F =:= export -> [{'_', [], [{message, [none]}]}];
wanted({_, F, 2}) when F =:= start_moving; F =:= send_invalid_session; F =:= terminate -> [{'_', [], [{message, [none, none]}]}];
wanted({'fluxer_gateway@guild@client', join, 3}) -> [{['$1', '_', '_'], [], [{message, ['$1', none, none]}]}];
wanted({'fluxer_gateway@guild@sessions@connect', _, 3}) -> [{['_', '$1', '_'], [], [{message, [none, '$1', none]}]}];
%% Of an answer to a join, who gave it: not the whole community, which it brings.
wanted({_, on_reply, 2}) ->
    [{['_', {joined, '$1', '_', '_'}], [], [{message, [none, {{joined, '$1', none, none}}]}]},
     {['_', '$1'], [], [{message, [none, {{{element, 1, '$1'}}}]}]}];
wanted({_, late_answer, 3}) ->
    [{['_', '_', {replied, {joined, '$1', '_', '_'}}], [], [{message, [none, none, {{replied, {{joined, '$1', none, none}}}}]}]},
     {'_', [], [{message, false}]}];
wanted({'fluxer_gateway@fork@late_guild_events', take, 2}) ->
    [{['_', {request, {session_moved, '$1', '_'}}], [], [{message, [none, {{request, {{session_moved, '$1', none}}}}]}]},
     {'_', [], [{message, false}]}];
%% Not the client's token.
wanted({_, resume, 5}) -> [{['$1', '_', '$2', '_', '_'], [], [{message, ['$1', none, '$2', none, none]}]}];
wanted({_, run, 2}) -> [{'_', [], [{message, [none, none]}, {return_trace}]}];
wanted({_, F, 2}) when F =:= spawn_presence; F =:= accept_handoff -> [{['_', '$1'], [], [{message, [none, '$1']}, {return_trace}]}];
wanted({M, F, _}) when F =:= execute_guild; F =:= forward_payload; F =:= load_and_start; F =:= init; F =:= take;
                       M =:= 'fluxer_gateway@presence@rpc' -> [{'_', [], [{message, '$_'}]}];
wanted(_) -> [{'_', [], [{message, '$_'}, {return_trace}]}].
returns(Point) -> lists:any(fun({_, _, Actions}) -> lists:member({return_trace}, Actions) end, wanted(Point)).

loop(S = #{file := File, calls := Calls}) ->
    receive
        {trace_ts, Pid, call, Point, Args, T} ->
            S1 = facts(fun() -> gw_moves:call(Point, Args) end, Pid, T, T, S),
            loop(case returns(Point) of
                true -> S1#{calls := Calls#{Pid => [{Point, Args, T} | lists:sublist(maps:get(Pid, Calls, []), 9)]}};
                false -> S1
            end);
        {trace_ts, Pid, return_from, Point, Result, T} ->
            case lists:dropwhile(fun({P, _, _}) -> P =/= Point end, maps:get(Pid, Calls, [])) of
                [{Point, Args, T0} | Rest] ->
                    loop(facts(fun() -> gw_moves:return(Point, Args, Result) end, Pid, T0, T, S#{calls := Calls#{Pid := Rest}}));
                [] -> loop(S)
            end;
        %% The last returns of a process that has ended may still be on their way: its calls go a second later.
        clock ->
            clock(File),
            Left = maps:without(maps:get(ended, S), Calls),
            loop(S#{calls := Left, ended := [Pid || Pid <- maps:keys(Left), not is_process_alive(Pid)]});
        _ -> loop(S)
    end.

facts(Find, Pid, T0, T1, S = #{file := File}) ->
    try
        lists:foldl(fun
            (views, Acc) -> views(Pid, T0, Acc);
            (F, Acc) -> write(File, {fact, T0, T1, Pid, F}), seen(F, Acc)
        end, S, Find())
    catch C:E:Trace -> write(File, {crashed, C, E, Trace}), S
    end.

%% What this node says of each community that any node has met, when that has changed. The other nodes know
%% them before this one does.
views(Pid, T0, S = #{file := File, folder := Folder, views := Views}) ->
    {ok, Names} = file:list_dir(Folder ++ "/communities"),
    Now = maps:from_list([{G, gw_moves:views(G)} || G <- lists:map(fun list_to_integer/1, Names)]),
    T1 = {erlang:monotonic_time(), erlang:unique_integer([monotonic])},
    _ = [write(File, {fact, T0, T1, Pid, V}) || {G, V} <- maps:to_list(Now), maps:get(G, Views, none) =/= V],
    S#{views := maps:merge(Views, Now)}.

seen(F, S = #{folder := Folder, communities := Known}) when is_integer(element(2, F)) ->
    G = element(2, F),
    is_map_key(G, Known) orelse file:write_file(Folder ++ "/communities/" ++ integer_to_list(G), <<>>),
    S#{communities := Known#{G => true}};
seen(_, S) -> S.

write(File, Term) ->
    Bin = term_to_binary(Term),
    ok = file:write(File, [<<(byte_size(Bin)):32>>, Bin]).

%% This VM's clock against the host's, once a second.
clock(File) ->
    T0 = erlang:monotonic_time(),
    Host = os:perf_counter(nanosecond),
    T1 = erlang:monotonic_time(),
    case erlang:convert_time_unit(T1 - T0, native, nanosecond) > ?SLACK div 4 of
        true -> clock(File);
        false -> write(File, {clock, T0, Host}), erlang:send_after(1000, self(), clock)
    end.

%% Every move that the files in FOLDER tell of: each node against the one that started after it, with the
%% communities it knew while it counted the old node as up (whose name a later node may get), and with the
%% accounts and sessions that had an app open. Writes FOLDER/moves/<n>-<join, drain, accounts or sessions>/
%% {Traces.tla,traces.txt}, n for the replacement.
moves([Folder]) ->
    Nodes = [read(F) || F <- lists:sort(filelib:wildcard(Folder ++ "/*.facts"))],
    Pairs = lists:zip(lists:droplast(Nodes), tl(Nodes)),
    lists:foreach(fun({N, {{Old, Facts1, End}, {New, Facts2, _}}}) ->
        Facts = Facts1 ++ Facts2,
        [First | _] = lists:sort([T0 || {T0, _, _, _, _} <- Facts2]),
        Traces = [gw_trace:trace(ms_since(First, Facts), G, {Old, New}, [served], ?SLACK)
            || G <- lists:usort([G || {T0, _, _, _, {view, G, Up, _, _}} <- Facts2, T0 < End, lists:member(Old, Up)])],
        [write(lists:flatten(io_lib:format("~s/moves/~b-~s/", [Folder, N, Kind])), N, gw_trace, Some) || Kind <- [join, drain], Some <- [[T || T = #{moves := K} <- Traces, K =:= Kind]], Some =/= []],
        [write(lists:flatten(io_lib:format("~s/moves/~b-~s/", [Folder, N, Kind])), N, By, Some)
            || {Kind, By} <- [{accounts, gw_accounts}, {sessions, gw_sessions}],
               Some <- [By:traces(ms_since(First, Facts), {Old, New}, End, ?SLACK)], Some =/= []]
    end, lists:enumerate(Pairs)).

write(To, N, By, Traces) ->
    ok = filelib:ensure_dir(To),
    ok = file:write_file(To ++ "Traces.tla", By:module(Traces)),
    ok = file:write_file(To ++ "traces.txt",
        [io_lib:format("trace ~b: replacement ~b, ~s~n", [I, N, By:text(T)]) || {I, T} <- lists:enumerate(Traces)]).

ms_since(First, Facts) -> [{T0, T1, (T1 - First) div 1000000, Where, F} || {T0, T1, _, Where, F} <- Facts].

read(Name) ->
    {ok, Bin} = file:read_file(Name),
    [{node, Node} | Terms] = terms(Bin),
    [] = [C || C <- Terms, element(1, C) =:= crashed],
    Clocks = [{T, Host} || {clock, T, Host} <- Terms],
    %% Every reading of a VM's clock differs from the others, in ns too.
    All = lists:usort([T || {fact, T0, T1, _, _} <- Terms, T <- [T0, T1]]),
    {Times, _} = lists:mapfoldl(fun(T, Last) -> N = max(Last + 1, host_time(T, Clocks)), {{T, N}, N} end, 0, All),
    Of = maps:from_list(Times),
    {_, End} = lists:last(Clocks),
    {Node, [{maps:get(T0, Of), maps:get(T1, Of), 0, {Node, Pid}, F} || {fact, T0, T1, Pid, F} <- Terms], End}.

terms(<<N:32, Bin:N/binary, Rest/binary>>) -> [binary_to_term(Bin) | terms(Rest)];
terms(_) -> [].

host_time({Mono, _}, Clocks) ->
    {T, Host} = lists:last([hd(Clocks) | [C || C = {At, _} <- Clocks, At =< Mono]]),
    Host + erlang:convert_time_unit(Mono - T, native, nanosecond).
