%% SPDX-License-Identifier: AGPL-3.0-or-later
%% The gateway's outside world: NATS (one queue group, in memory), the API's HTTP answers, and the
%% API's own client. Rewritten by eta like the gateway, so its waits run on the virtual clock.
-module(gw_stub).
-export([http_post/4, nats_subscribe/3, nats_unsubscribe/1, nats_reply/2, nats_ready/0,
         erpc_multicall/5, erpc_multicall/3, rpc_multicall/5, process_info/2, unique_integer/0, unique_integer/1,
         phash2/1, phash2/2, log/2, wire/0, wire_text/2, wire_close/3, received/0, watched/3, api_call/2, pause/1, pause_up_to/1, world/0]).

http_post(_Url, _Headers, Body, Timeout) ->
    timer:sleep(rand:uniform(20)),
    {reply, Status, Text} =
        try 'support@eta_rig':answer(Body)
        catch C:E:S -> gw_obs:note({answer_crash, C, E, S}), {reply, 500, <<>>}
        end,
    log(http, {iolist_to_binary(Body), Status, Text}),
    Late = late(Body),
    case Late > Timeout of
        true ->
            timer:sleep(Timeout),
            {error, timeout};
        false when Late > 0 ->
            gw_obs:note({slow_from, Late}),
            timer:sleep(Late),
            gw_obs:note(slow_over),
            {ok, {response, Status, Text}};
        false ->
            {ok, {response, Status, Text}}
    end.

%% After gw_obs:put(slow, {Node, Ms}), that node's next request for roles is answered late, with
%% what was true when it asked.
late(Body) ->
    case gw_obs:get(slow, none) of
        {Node, Ms} when Node =:= node() ->
            case binary:match(iolist_to_binary(Body), <<"\"roles\"">>) of
                nomatch -> 0;
                _ -> gw_obs:put(slow, none), Ms
            end;
        _ -> 0
    end.

nats_subscribe(Subject, _Queue, To) ->
    gw_obs:sub(Subject, To),
    {ok, {subscription_id, 1, gw_obs:get(nats, undefined)}}.
nats_unsubscribe(To) -> gw_obs:unsub(To), nil.
nats_ready() -> true.
nats_reply(ReplyTo, Payload) ->
    case gw_obs:get({reply, ReplyTo}, undefined) of
        undefined -> {error, not_connected};
        Pid -> Pid ! {nats_reply, ReplyTo, Payload}, {ok, nil}
    end.

%% What fluxer_api's NatsGatewayRpcTransport does: one request to one member of the queue group,
%% 5 s to answer.
api_call(Method, Payload) ->
    Subject = <<"rpc.gateway.", Method/binary>>,
    case lists:sort([To || {<<"rpc.gateway.>">>, To} <- gw_obs:subs()]) of
        [] -> {error, no_responders};
        Members ->
            {subject, Pid, Tag} = lists:nth(rand:uniform(length(Members)), Members),
            Key = erlang:unique_integer(),
            gw_obs:put({reply, Key}, self()),
            Pid ! {Tag, {nats_message, Subject, {some, Key}, Payload}},
            receive {nats_reply, Key, Body} -> {ok, Body} after 5000 -> {error, timeout} end
    end.

erpc_multicall(Nodes, M, F, A, Timeout) ->
    [try {ok, erpc:call(N, M, F, A, Timeout)} catch C:R -> {C, R} end || N <- Nodes].
erpc_multicall(Nodes, Fun, Timeout) ->
    [try {ok, erpc:call(N, Fun, Timeout)} catch C:R -> {C, R} end || N <- Nodes].
rpc_multicall(Nodes, M, F, A, Timeout) ->
    Rs = [{N, rpc:call(N, M, F, A, Timeout)} || N <- Nodes],
    {[R || {_, R} <- Rs, R =/= {badrpc, nodedown}], [N || {N, {badrpc, nodedown}} <- Rs]}.

process_info(Pid, Items) when Pid =:= self() -> erlang:process_info(Pid, Items);
process_info(_, Items) when is_list(Items) -> [idle(I) || I <- Items];
process_info(_, Item) -> idle(Item).
idle(message_queue_len) -> {message_queue_len, 0};
idle(status) -> {status, waiting}.

unique_integer() -> gw_obs:next(unique).
unique_integer(_) -> gw_obs:next(unique).
phash2(T) -> erlang:phash2(numbered(T)).
phash2(T, Range) -> erlang:phash2(numbered(T), Range).
numbered(P) when is_pid(P); is_reference(P) -> {numbered, gw_obs:number(P)};
numbered(T) when is_tuple(T) -> list_to_tuple([numbered(X) || X <- tuple_to_list(T)]);
numbered([H | T]) -> [numbered(H) | numbered(T)];
numbered(X) -> X.

log(Level, Text) ->
    case persistent_term:get(gw_log, false) of
        true -> gw_obs:note({log, node(), Level, Text});
        false -> nil
    end.

%% A socket's connection: the client is in the socket's own process and asks for what came.
wire() -> nil.
wire_text(_, Payload) -> wire_took({text, iolist_to_binary(Payload)}), {ok, nil}.
wire_close(_, Code, _) -> wire_took({shut, Code}), nil.
wire_took(What) -> put(wire, received() ++ [What]).
received() -> case erase(wire) of undefined -> []; L -> L end.

%% One of gw_build's `halts`, or a call that gw_moves looks at: what that says is noted with the number of the
%% last note before the call. gw_moves looks at other functions of the same modules, so their names count too.
watched({'fluxer_gateway@guild@rpc@infra', handle, 1}, _, Run) -> held_up(10, Run());
watched({'fluxer_gateway@presence@client', connect, 1}, _, Run) -> held_up(10, Run());
%% Longer, as a session's move takes several messages between the nodes.
watched({'fluxer_gateway@session@manager@shard', ask_resume, 4}, _, Run) -> held_up(30, Run());
watched(Point, Args, Run) ->
    Began = gw_obs:next(note),
    facts(Began, fun() -> gw_moves:call(Point, Args) end),
    Result = Run(),
    facts(Began, fun() -> gw_moves:return(Point, Args, Result) end),
    Result.
held_up(Ms, Result) ->
    case rand:uniform(4) of 1 -> pause_up_to(Ms); _ -> nil end,
    Result.
facts(Began, Find) ->
    try [gw_obs:note({fact, node(), self(), Began, case F of views -> gw_moves:views(gw_obs:get(guild_id, none)); _ -> F end})
            || F <- Find()],
        [Pid ! rejoined || {session, {let_in, _, _}} <- Find(), Pid <- [gw_obs:get(rejoined, none)], is_pid(Pid)]
    catch C:E:T -> gw_obs:note({crashed, facts, C, E, T})
    end.

pause_up_to(Ms) -> pause(rand:uniform(Ms)).
pause(Ms) -> receive after Ms -> nil end.

%% The process that stands for the NATS server.
world() -> gw_obs:put(nats, self()), pause(infinity).
