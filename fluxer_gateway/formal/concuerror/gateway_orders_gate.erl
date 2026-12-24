%% SPDX-License-Identifier: AGPL-3.0-or-later
%% What the programs in gateway_orders.gleam cannot say in Gleam. Concuerror runs this too.
-module(gateway_orders_gate).
-export([settled/0, stop/0, others/0]).

%% The start gate's own two numbers once it has taken every message sent so far: permits out and
%% people queued. (`sys:get_state` needs monitor/3, which Concuerror lacks, so this asks with a
%% message that the gate answers anyway.)
settled() ->
    {some, {gate, Counters, Name}} = persistent_term:get(fluxer_gateway_start_gate),
    Done = make_ref(),
    Name ! {Name, {cancel_wait, {subject, self(), make_ref()}, {subject, self(), Done}}},
    receive {Done, nil} -> ok end,
    {atomics:get(Counters, 1), atomics:get(Counters, 3)}.

stop() ->
    {some, {gate, _, Name}} = persistent_term:get(fluxer_gateway_start_gate),
    Pid = whereis(Name),
    unlink(Pid),
    exit(Pid, kill),
    nil.

%% Every other process of the program (the tool's own have a name). One that ends while this looks
%% counts: it may have started another.
others() ->
    [P || P <- processes(), P =/= self(), not named(P)].

named(P) ->
    case process_info(P, registered_name) of
        {registered_name, _} -> true;
        _ -> false
    end.
