%% SPDX-License-Identifier: AGPL-3.0-or-later
%% What a node did while communities, presences and sessions moved, as short facts: which calls of the
%% gateway to look at, and what each says. Knows the gateway's records by position, and crashes when one
%% no longer fits. gw_trace reads the facts of a community, gw_accounts those that begin with `account`.
-module(gw_moves).
-export([points/0, call/2, return/3, views/1, key/2]).

-define(SHARD, 'fluxer_gateway@guild@manager@shard').
-define(SERVER, 'fluxer_gateway@guild@server').
-define(RPC, 'fluxer_gateway@rpc@server').
-define(INFRA, 'fluxer_gateway@guild@rpc@infra').
-define(ROUTER, 'fluxer_gateway@cluster@router').
-define(LIVENESS, 'fluxer_gateway@cluster@liveness').
-define(SESSION, 'fluxer_gateway@session@server').
-define(DEPARTURE, 'fluxer_gateway@session@departure').
-define(PRESENCE, 'fluxer_gateway@presence@server').
-define(PRESENCE_STATE, 'fluxer_gateway@presence@state').
-define(PRESENCES, 'fluxer_gateway@presence@manager').
-define(PRESENCE_RPC, 'fluxer_gateway@presence@rpc').
-define(ROUTE, 'fluxer_gateway@presence@route').
-define(LATE, 'fluxer_gateway@fork@late_presence_inputs').

points() ->
    [{?SHARD, handle, 2}, {?SHARD, load_and_start, 3}, {?SERVER, private, 2}, {?RPC, execute_guild, 4}, {?INFRA, forward_payload, 3},
     {?INFRA, dispatch, 1}, {?INFRA, dispatch_many, 1}, {?ROUTER, publish, 1}, {?LIVENESS, set, 2},
     {?SESSION, arrive, 2}, {?SESSION, step, 2}, {?SESSION, stop, 1}, {?DEPARTURE, run, 2}, {?DEPARTURE, pass, 3},
     {?PRESENCE_STATE, init, 4}, {?PRESENCE_STATE, start_moving, 2}, {?PRESENCE, step, 2}, {?LATE, take, 2}, {?LATE, pass_on, 4},
     {?PRESENCES, spawn_presence, 2}, {?PRESENCES, accept_handoff, 2}, {?PRESENCES, lookup_all, 2}, {?PRESENCE_RPC, dispatch, 1},
     {?ROUTE, build, 1}].

%% Facts known as the call starts.
call({?SHARD, load_and_start, 3}, [_, {guild_id, G}, _]) -> [{cold_load, G}];
call({?SERVER, private, 2}, [_, Control]) -> [{take, taken(Control)}];
call({?RPC, execute_guild, 4}, [Method, Payload, _, _]) -> [{asked, G, Keys} || {G, Keys} <- dispatched(Method, Payload)];
call({?INFRA, forward_payload, 3}, [{node, To}, Method, Payload]) -> [{forward, G, To, Keys} || {G, Keys} <- dispatched(Method, Payload)];
call({?INFRA, _, 1}, [Params]) -> {G, Keys} = request(Params), [{run, G, Keys}];
call({?SESSION, arrive, 2}, [State, Moved]) ->
    {user_id, U} = element(4, State),
    [{account, {session, U, element(2, State), case Moved of {some, {moved, _, _, {some, Link}, _, _, _, _}} -> linked(Link); _ -> none end}}];
call({?SESSION, step, 2}, [_, Message]) -> [{account, {hears, H}} || H <- heard(Message)];
call({?SESSION, stop, 1}, _) -> [{account, closes}];
call({?DEPARTURE, run, 2}, _) -> [{account, leaves}];
call({?DEPARTURE, pass, 3}, [_, _, Message]) -> [{account, {hears, H}} || H <- heard(Message)];
call({?PRESENCE_STATE, init, 4}, [Request, _, Monitors, _]) -> [{account, {born, element(2, Request), carried(Request, Monitors)}}];
call({?PRESENCE_STATE, start_moving, 2}, _) -> [{account, moves}];
call({?PRESENCE, step, 2}, [_, Input]) -> [{account, {takes, X}} || X <- input(Input)];
call({?LATE, take, 2}, [Input, _]) -> [{account, {takes, X}} || X <- input(Input)];
call({?PRESENCE_RPC, dispatch, 1}, [Params]) ->
    #{<<"user_id">> := U, <<"event">> := Event, <<"data">> := Data} = maps:from_list(Params),
    [{account, {asked, number(json(U)), key(string:uppercase(json(Event)), json(Data))}}];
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
return({?DEPARTURE, run, 2}, _, _) -> [{account, goes}];
return({?LATE, pass_on, 4}, [_, _, _, true], _) -> [{account, ends}];
return({?PRESENCES, spawn_presence, 2}, [_, Request], {_, {ok, Inbox}}) when element(9, Request) =:= none ->
    [{account, {starts, element(2, Request), owner(Inbox)}}];
return({?PRESENCES, accept_handoff, 2}, [_, Request], {_, Result}) ->
    [{account, {offered, element(2, Request), case Result of
        {error, nil} -> refused;
        {ok, {handoff_running, Inbox}} -> {meets, owner(Inbox)};
        {ok, {handoff_spawned, Inbox}} -> {handed, owner(Inbox)}
    end}}];
return({?PRESENCES, lookup_all, 2}, [U, _], Result) ->
    [{account, {found, U, case Result of {ok, Inboxes} -> [owner(I) || I <- Inboxes]; {error, not_found} -> []; _ -> failed end}}];
return({?ROUTE, build, 1}, [Nodes], _) -> [{account, {table, Nodes}}];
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

%% What a session's process takes, of what matters to its presence. The old process takes the same.
heard({inbox, {dispatch, Event, Payload}}) -> [{event, key(Event, json(Payload))}];
heard({inbox, {presence_rebound, Kept}}) -> [{rebound, Kept}];
heard({ctl, presence_moved}) -> [moved];
heard({ctl, {move_done, _, Kept}}) -> [{done, Kept}];
heard({ctl, {relayed, Message}}) -> [{relayed, H} || H <- heard({inbox, Message})];
heard({ctl, {relayed_control, Message}}) -> [{relayed, H} || H <- heard({ctl, Message})];
heard({tick, {presence_replied, Result}}) -> [{answer, answer(Result)}];
heard({late, {found, Result}}) -> [{answer, answer(Result)}];
heard({watch, {process_down, _, Pid, _}}) -> [{down, Pid}];
heard(_) -> [].
answer({ok, Link}) -> linked(Link);
answer({error, _}) -> none.
linked({presence_link, _, _, _, Inbox, _}) -> owner(Inbox).
owner({subject, Pid, _}) -> Pid.

%% What a presence takes, of what matters to its sessions, with the monitor it holds from then on.
input({connect_session, Session, _, _, _, _, _, _}) -> [{connect, process(Session), none}];
input({connect, {connect_request, Session, _, _, _, _, _, Monitor}, _}) -> [{connect, process(Session), Monitor}];
input({repoint_session, Session, _}) -> [{repoint, process(Session), none}];
input({repoint, Session, _, Monitor}) -> [{repoint, process(Session), Monitor}];
input({session_down, Monitor, Ending}) -> [{down, Monitor, Ending}];
input({disconnect, Id, Owner}) -> [{disconnect, {Id, owner(Owner)}}];
input({user_dispatch, _, Event, Data, _}) -> [{event, key(Event, json(Data))}];
input({adopt_handoff, _, _}) -> [{adopt, []}];
input({adopt, Request, Monitors, _}) -> [{adopt, carried(Request, Monitors)}];
input({move_finished, _, {ok, Inbox}}) -> [{moved, owner(Inbox)}];
input({move_finished, _, {error, nil}}) -> [{moved, none}];
input({grace_expired, _}) -> [forgets];
input(idle_check) -> [idles];
input(_) -> [].
process({session_ref, Id, _, Inbox}) -> {Id, owner(Inbox)}.
carried(Request, Monitors) ->
    case element(9, Request) of
        none -> [];
        {some, Carried} -> [{process(element(2, S)), M} || {S, M} <- lists:zip(element(7, Carried), Monitors)]
    end.
number(N) when is_integer(N) -> N;
number(Text) -> binary_to_integer(Text).

%% The same event has the same key wherever it is seen.
key(Event, Payload) -> {Event, erlang:phash2(Payload)}.
