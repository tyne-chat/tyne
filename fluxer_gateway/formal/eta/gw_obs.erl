%% SPDX-License-Identifier: AGPL-3.0-or-later
%% The harness's notebook: one table outside both simulated nodes, not rewritten by eta.
-module(gw_obs).
-export([new/0, stop/0, note/1, all/0, facts/0, put/2, get/2, procs/0, next/1, number/1, subs/0, sub/2, unsub/1]).

new() ->
    _ = ets:new(gw_obs, [named_table, public, ordered_set]),
    ok.
stop() -> ets:delete(gw_obs), ok.

%% What happened, with the virtual time.
note(What) ->
    N = next(note),
    ets:insert(gw_obs, {{n, N}, eta_time:monotonic_time(millisecond), What}),
    nil.
all() -> [{T, W} || {{n, _}, T, W} <- ets:tab2list(gw_obs)].

%% The facts of gw_moves and the frames people got, each with the numbers between which it happened.
facts() ->
    lists:append([case W of
        {fact, Node, Pid, Began, F} -> [{Began, N, T, {Node, Pid}, F}];
        {frame, Who, _, Event, Id} -> [{N, N, T, person, {frame, Who, gw_moves:key(Event, #{<<"id">> => Id})}}];
        _ -> []
    end || {{n, N}, T, W} <- ets:tab2list(gw_obs)]).

put(K, V) -> ets:insert(gw_obs, {{k, K}, V}), nil.
get(K, Default) -> case ets:lookup(gw_obs, {k, K}) of [{_, V}] -> V; [] -> Default end.

%% Numbers that are the same in every run of one seed.
next(K) ->
    case ets:whereis(gw_obs) of
        undefined -> erlang:unique_integer([positive, monotonic]);
        _ -> ets:update_counter(gw_obs, {c, K}, 1, {{c, K}, 1000})
    end.
number(P) ->
    case ets:lookup(gw_obs, {num, P}) of
        [{_, N}] -> N;
        [] -> N = next(num), ets:insert(gw_obs, {{num, P}, N}), N
    end.

%% NATS subscriptions.
sub(Subject, To) -> ets:insert(gw_obs, {{sub, Subject, To}, 1}), nil.
unsub(To) -> ets:match_delete(gw_obs, {{sub, '_', To}, '_'}), nil.
subs() -> [{S, To} || {{sub, S, To}, _} <- ets:tab2list(gw_obs)].

%% Every live process on a simulated node.
procs() -> [P || P <- erlang:processes(), eta_net:node_of(P) =/= undefined].
