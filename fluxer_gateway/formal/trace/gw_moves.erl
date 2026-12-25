%% SPDX-License-Identifier: AGPL-3.0-or-later
%% What a node did during a community's move, as short facts: which calls of the gateway to look at,
%% and what each says. Knows the gateway's records by position, and crashes when one no longer fits.
-module(gw_moves).
-export([points/0, call/2, return/3, views/1, key/2]).

-define(SHARD, 'fluxer_gateway@guild@manager@shard').
-define(SERVER, 'fluxer_gateway@guild@server').
-define(RPC, 'fluxer_gateway@rpc@server').
-define(INFRA, 'fluxer_gateway@guild@rpc@infra').
-define(ROUTER, 'fluxer_gateway@cluster@router').
-define(LIVENESS, 'fluxer_gateway@cluster@liveness').

points() ->
    [{?SHARD, handle, 2}, {?SHARD, load_and_start, 3}, {?SERVER, private, 2}, {?RPC, execute_guild, 4}, {?INFRA, forward_payload, 3},
     {?INFRA, dispatch, 1}, {?INFRA, dispatch_many, 1}, {?ROUTER, publish, 1}, {?LIVENESS, set, 2}].

%% Facts known as the call starts.
call({?SHARD, load_and_start, 3}, [_, {guild_id, G}, _]) -> [{cold_load, G}];
call({?SERVER, private, 2}, [_, Control]) -> [{take, taken(Control)}];
call({?RPC, execute_guild, 4}, [Method, Payload, _, _]) -> [{asked, G, Keys} || {G, Keys} <- dispatched(Method, Payload)];
call({?INFRA, forward_payload, 3}, [{node, To}, Method, Payload]) -> [{forward, G, To, Keys} || {G, Keys} <- dispatched(Method, Payload)];
call({?INFRA, _, 1}, [Params]) -> {G, Keys} = request(Params), [{run, G, Keys}];
call(_, _) -> [].

%% Facts known once it is over.
return({?SHARD, handle, 2}, [Old, Message], Next) ->
    {continue, New, _} = Next,
    Now = guilds(New),
    Kind = taken(Message),
    case Message of
        _ when is_tuple(Message), is_tuple(element(2, Message)), element(1, element(2, Message)) =:= guild_id ->
            [{shard, element(2, element(2, Message)), Kind, entry(element(2, element(2, Message)), Now)}];
        _ ->
            Was = guilds(Old),
            [{shard, G, Kind, entry(G, Now)} || G <- maps:keys(maps:merge(Was, Now)), entry(G, Was) =/= entry(G, Now)]
    end;
return({?INFRA, F, 1}, [Params], Result) when F =:= dispatch; F =:= dispatch_many ->
    {G, Keys} = request(Params),
    [{ran, G, Keys, case Result of {ok, _} -> ok; {error, Why} -> Why end}];
return({?ROUTER, publish, 1}, _, _) -> [views];
return({?LIVENESS, set, 2}, _, _) -> [views];
return(_, _, _) -> [].

%% What this node says of a community now: which nodes it counts as up, the owner, and whether a copy may start here.
views(G) ->
    {ok, Id} = 'fluxer_gateway@core@id':guild_id(G),
    Owner = case ?ROUTER:owner_node({guild_key, Id}, guilds) of {ok, {node, N}} -> N; {error, nil} -> none end,
    {view, G, [N || {node, N} <- ?ROUTER:reachable_with(guilds)], Owner, ?ROUTER:start_allowed(Id)}.

guilds({state, _, _, Guilds, _, _, _, _, _}) -> Guilds.

entry(G, Guilds) ->
    case Guilds of
        #{G := {running, {handle, _, _, Pid}, _, Origin}} -> {running, origin(Origin), Pid};
        #{G := {loading, _, _, _, Origin, Transfer, _}} -> {loading, origin(Origin), Transfer =/= none};
        #{G := _} -> error({unknown_entry, maps:get(G, Guilds)});
        #{} -> none
    end.
origin({transferred, _}) -> transferred;
origin(O) when is_atom(O) -> O.

%% How a community's process ended: by itself, or not.
taken({guild_down, {process_down, _, _, normal}}) -> stopped;
taken({dispatch, Event, Payload}) -> {events, [key(Event, Payload)]};
taken({dispatch_many, Events}) -> {events, [key(E, P) || {E, P} <- Events]};
taken({replay, Events}) -> {replay, [key(E, P) || {E, P} <- Events]};
taken(Control) when is_tuple(Control) -> element(1, Control);
taken(Control) -> Control.

dispatched(Method, Payload) when Method =:= <<"guild.dispatch">>; Method =:= <<"guild.dispatch_many">> ->
    {ok, Params} = 'fluxer_gateway@guild@rpc@params':of_object('fluxer_gateway@core@raw_json':wrap(Payload)),
    [request(Params)];
dispatched(_, _) -> [].

request(Params) ->
    P = 'fluxer_gateway@guild@rpc@params',
    {ok, {guild_id, G}} = P:guild(Params),
    {G, case P:field(Params, <<"events">>) of
            {ok, Many} -> {ok, Es} = 'fluxer_gateway@util@decode':events(json(Many)), [key(E, D) || {E, D} <- Es];
            {error, _} ->
                {ok, Raw} = P:field(Params, <<"event">>),
                {ok, Event} = P:string(Raw),
                {ok, Data} = P:field(Params, <<"data">>),
                [key(Event, json(Data))]
        end}.
json(Raw) ->
    {ok, V} = 'fluxer_gateway@util@decode':decode_json('fluxer_gateway@core@raw_json':to_bits(Raw)),
    V.

%% The same event has the same key wherever it is seen.
key(Event, Payload) -> {Event, erlang:phash2(Payload)}.
