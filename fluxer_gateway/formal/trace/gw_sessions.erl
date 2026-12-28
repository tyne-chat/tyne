%% SPDX-License-Identifier: AGPL-3.0-or-later
%% Turns the facts of gw_moves into a trace for tla/SessionTrace.tla: how one session moved, with one of its
%% communities and its client's connections. The facts are as in gw_trace.
-module(gw_sessions).
-export([traces/2, traces/4, module/1, text/1]).

%% One trace for each session that the old node had before the new one came, and each community it was in
%% there. It begins just before the new node's first fact, at a moment at which the client had everything, and
%% ends a second after the old node was gone (End), at the next such moment. Sessions that were closed
%% meanwhile are left out. Slack: by how much the times of two nodes may differ.
traces(Facts, Nodes) -> traces(Facts, Nodes, infinity, 0).
traces(Facts0, {Old, New}, End, Slack) ->
    Facts = lists:sort([{T1, T0, Ms, Where, F} || {T0, T1, Ms, Where, F} <- Facts0]),
    [First | _] = [T || {T, _, _, {N, _}, _} <- Facts, N =:= New],
    Copies = lists:usort([{G, case N of Old -> "P"; _ -> "Q" end, Pid} || {_, _, _, {N, _}, {shard, G, _, {running, _, Pid}}} <- Facts]),
    Here = [{Id, N, Pid} || {_, _, _, {N, Pid}, {session, {here, Id, _}}} <- Facts],
    Gone = [Pid || {_, _, _, {_, Pid}, {account, goes}} <- Facts],
    Closed = [Id || {T, _, _, {_, Pid}, {account, closes}} <- Facts, T =< End, not lists:member(Pid, Gone), {Id, _, P} <- Here, P =:= Pid],
    lists:append([trace(Id, G, Old, S1, [P || {Id1, N1, P} <- Here, Id1 =:= Id, N1 =:= New], [{Pid, C} || {G1, C, Pid} <- Copies, G1 =:= G],
                        Facts, First, End, Slack)
        || {Id, N, S1} <- lists:usort(Here), N =:= Old, not lists:member(Id, Closed), G <- communities(S1, Facts, First)]).

communities(S1, Facts, First) ->
    lists:usort([G || {T, _, _, {_, Pid}, {session, F}} <- Facts, T < First, Pid =:= S1,
        G <- case F of {let_in, X, _} -> [X]; {here, _, L} when is_list(L) -> L; _ -> [] end]).

trace(Id, G, Old, S1, News, Copies, Facts, First, End, Slack) ->
    Sockets = lists:usort([Pid || {_, _, _, {_, Pid}, {session, F}} <- Facts, case F of {gets, X, _, _} -> X =:= Id; {comes_back, X, _} -> X =:= Id; _ -> false end]),
    Of = maps:from_list(Copies ++ [{S1, "S1"} | [{P, "S2"} || P <- News]] ++ [{P, socket} || P <- Sockets]),
    All0 = theirs(G, [F || F = {_, _, _, {_, Pid}, _} <- Facts, is_map_key(Pid, Of)]),
    Mine = case End of infinity -> All0; _ -> reached(All0) end,
    S0 = #{id => Id, g => G, who => Of, in => false, socket => none, back => none, due => [], done => false},
    case start(Mine, First, S0, none) of
        none -> [];
        {Before, S = #{socket := K}, After0} ->
            After = until(After0, End, S, []),
            Keys = [K1 || {_, _, _, _, {session, {community, {events, Ks}}}} <- After, K1 <- Ks],
            %% An event that was sent twice cannot be told from its double.
            Names = maps:from_list([{K1, "e" ++ integer_to_list(I)} || {I, K1} <- lists:enumerate([X || X <- Keys, length([Y || Y <- Keys, Y =:= X]) =:= 1])]),
            Back = [{T, Seq} || {T, _, _, _, {session, {comes_back, _, Seq}}} <- After],
            {Lines, #{sockets := All}} = lists:foldl(fun({T1, T0, Ms, {N, Pid}, F}, {Acc, Now}) ->
                {Found, Next} = line(F, maps:get(Pid, Of), Pid, N =:= Old, Now#{back := [B || B = {T, _} <- Back, T > T1]}),
                %% The old process has gone only as the call returns.
                {[{{case F of {account, goes} -> T1; _ -> T0 end, T1}, Ms, N, L} || L <- Found] ++ Acc, Next}
            end, {[], S#{names => Names, sockets => [K], replayed => false, kept => [], settled => false, away => [], back => []}}, After),
            [#{session => Id, community => G, before => Before, events => maps:values(Names), sockets => length(All),
               lines => gw_trace:ordered(lists:sort(Lines), Slack)}]
    end.

%% A client can get the same news from several communities, and from its presence: from this one is what names it,
%% and what names none, unless this one sent the same.
theirs(G, Facts) ->
    Named = maps:from_list([{K, true} || {_, _, _, _, {session, {gets, _, _, {event, G1, K}}}} <- Facts, G1 =:= G]),
    [case Fact of
        {T1, T0, Ms, Where, {session, {gets, Id, Seq, {event, From, K}}}} ->
            Ours = From =:= G orelse From =:= none andalso not is_map_key(K, Named),
            {T1, T0, Ms, Where, {session, {gets, Id, Seq, {event, case Ours of true -> K; false -> elsewhere end}}}};
        _ -> Fact
    end || Fact <- Facts].

%% On real nodes a community also takes events that are not for everybody, and nobody writes down for whom. So an
%% event counts there only if the session or its client got it: one that reached neither is not missed.
reached(Facts) ->
    Got = maps:from_list([{K, true} || {_, _, _, _, {session, F}} <- Facts, K <- case F of
        {hears, {event, _, X}} -> [X]; {hears, {relayed, {event, _, X}}} -> [X]; {gets, _, _, {event, X}} -> [X]; _ -> [] end]),
    [case Fact of
        {T1, T0, Ms, Where, {session, {community, {events, Ks}}}} ->
            {T1, T0, Ms, Where, {session, {community, {events, [K || K <- Ks, is_map_key(K, Got)]}}}};
        _ -> Fact
    end || Fact <- Facts].

%% The last moment before First at which the session was in the community and its client had everything.
start([Fact = {T, _, _, _, _} | Rest], First, S, Best) when T < First ->
    S1 = next(Fact, S),
    start(Rest, First, S1, case calm(S1) of true -> {T, S1, Rest}; false -> Best end);
start(_, _, _, Best) -> Best.
%% The facts up to the moment at which a trace ends.
until([Fact = {T, _, _, _, _} | Rest], End, S, Acc) ->
    %% What a RESUME brings comes right after its answer, and belongs to the trace too (tyne-chat/tyne#1420).
    Last = max(End, maps:get(answered, S, End)),
    case End =/= infinity andalso T > Last + 1000000000 andalso calm(S) andalso maps:get(done, S) of
        true -> lists:reverse(Acc);
        false -> until(Rest, End, next(Fact, S), [Fact | Acc])
    end;
until([], _, _, Acc) -> lists:reverse(Acc).

%% due: events that a copy of the community has taken and the client has not got. back: a connection that came back
%% and has no answer yet, which what the client missed can overtake.
calm(#{in := In, socket := K, due := Due}) -> In andalso K =/= none andalso Due =:= [].
next({T, _, _, {_, Pid}, F}, S = #{g := G, who := Of, due := Due, in := In, back := Back}) ->
    case {maps:get(Pid, Of), F} of
        {"S1", {session, {here, _, L}}} when is_list(L) -> S#{in := lists:member(G, L)};
        {"S1", {session, {let_in, G, _}}} -> S#{in := true};
        {"S2", {session, {hears, {done, _}}}} -> S#{done := true};
        {[_], {session, {community, {events, Ks}}}} when In -> S#{due := Due ++ Ks};
        {socket, {session, {gets, _, _, {event, K}}}} when Pid =:= Back -> S#{due := lists:delete(K, Due)};
        {socket, {session, {gets, _, _, _}}} when Pid =:= Back -> S;
        {socket, {session, {gets, _, _, {event, K}}}} -> S#{socket := Pid, due := lists:delete(K, Due)};
        {socket, {session, {gets, _, _, _}}} -> S#{socket := Pid};
        {socket, {session, {answered, _}}} -> (S#{socket := Pid, back := none})#{answered => T};
        {socket, {session, {comes_back, _, _}}} -> S#{socket := none, back := Pid};
        {socket, {session, hangs_up}} -> S#{socket := none};
        _ -> S
    end.

%% P and Q: the community on the old node and the new one. S1 and S2: the session there.
line({session, {community, {events, Ks}}}, "Q", _, _, S = #{replayed := false, kept := Kept}) -> {[], S#{kept := Kept ++ Ks}};
line({session, {community, {events, Ks}}}, C = [_], _, _, S) -> {takes(C, Ks, S), S};
line({session, {community, {replay, _}}}, "Q", _, _, S = #{kept := Kept}) -> {[#{o => "replay"} | takes("Q", Kept, S)], S#{replayed := true}};
line({session, {community, freeze}}, "P", _, _, S) -> {[#{o => "freeze"}], S};
line({session, {community, moved}}, "P", _, _, S) -> {[#{o => "moved"}], S};
line({session, {community, unfreeze}}, "P", _, _, S) -> {[gw_trace:other("P", unfreeze, "")], S};
line({session, {lets_in, {Id, Pid}}}, C = [_], _, _, S = #{id := Id, who := Of}) -> {[#{o => "lets in", c => C, x => maps:get(Pid, Of)}], S};
line({session, {moved_over, {Id, _}}}, C = [_], _, _, S = #{id := Id}) -> {[#{o => "is told", c => C}], S};
line({account, leaves}, "S1", _, _, S) -> {[#{o => "leaves"}], S};
line({account, goes}, "S1", _, _, S) -> {[#{o => "goes"}], S};
line({session, exports}, "S1", _, _, S) -> {[#{o => "exports"}], S};
line({session, {here, _, L}}, "S2", _, _, S = #{g := G}) -> {[#{o => "arrives", linked => is_list(L) andalso lists:member(G, L)}], S};
line({session, {joins, G}}, X = [$S, _], _, _, S = #{g := G}) -> {[#{o => "joins", x => X}], S};
line({session, {let_in, G, Pid}}, X = [$S, _], _, _, S = #{g := G, who := Of}) -> {[#{o => "let in", x => X, c => maps:get(Pid, Of)}], S};
line({session, {not_let_in, Why}}, X = [$S, _], _, _, S) -> {[gw_trace:other(X, not_let_in, Why)], S};
%% What reaches the new process directly waits there until the old one is done, and is taken once more then.
line({session, {hears, {relayed, H}}}, "S2", _, _, S) -> {[L#{o => "relayed"} || L <- heard(H, S)], S};
line({session, {hears, {done, Gs}}}, "S2", _, _, S = #{g := G}) -> {[#{o => "relayed", k => "done", kept => lists:member(G, Gs)}], S#{settled := true}};
line({session, {hears, H = {reattach, _}}}, "S2", _, _, S) -> {[L#{o => "relayed"} || L <- heard(H, S)], S};
line({session, {hears, H}}, X = [$S, _], _, _, S = #{settled := Settled}) ->
    Late = X =:= "S2" andalso not Settled andalso element(1, H) =/= resume,
    {[L#{o => "hears", x => X} || not Late, L <- heard(H, S)], S};
line({session, {comes_back, _, _}}, socket, Pid, OnOld, S = #{sockets := Ks}) ->
    {[#{o => "comes back", k => length(Ks) + 1, n => case OnOld of true -> "A"; false -> "B" end}], S#{sockets := Ks ++ [Pid]}};
line({session, F}, socket, Pid, _, S = #{sockets := Ks, who := Of, away := Away}) ->
    case [I || {I, P} <- lists:enumerate(Ks), P =:= Pid] of
        [] -> {[], S};
        [I] -> {[L#{i => I} || L <- case F of
            {answered, Who} -> [#{o => "answered", x => maps:get(Who, Of, "refused")}];
            {gets, _, Seq, {event, Key}} -> [L#{o => "gets", lost => unseen(Seq, Pid, S)} || L <- heard({event, maps:get(g, S), Key}, S)];
            {gets, _, Seq, {What, G}} -> [#{o => "gets", k => atom_to_list(What), lost => unseen(Seq, Pid, S)} || G =:= maps:get(g, S)];
            {gets, _, _, What} -> [#{o => "gets", k => atom_to_list(What), lost => false}];
            told_gone -> [#{o => "told gone"}];
            hangs_up -> [#{o => "hangs up"}]
        end], case F of {gets, _, _, reconnect} -> S#{away := [Pid | Away]}; _ -> S end}
    end;
line(_, _, _, _, S) -> {[], S}.

%% Whether the client never got this frame, as its connection had ended without the socket's process knowing: it
%% says what it has when it comes back.
unseen(Seq, _, #{back := [{_, Has} | _]}) -> Seq > Has;
unseen(_, Pid, #{away := Away}) -> lists:member(Pid, Away).

takes(C, Ks, #{names := Names}) -> [#{o => "takes", c => C, e => maps:get(K, Names)} || K <- Ks, is_map_key(K, Names)].

heard({event, G, K}, #{g := G, names := Names}) -> [#{k => "event", e => maps:get(K, Names)} || is_map_key(K, Names)];
heard({down, G}, #{g := G}) -> [#{k => "down"}];
heard({lost, G}, #{g := G}) -> [#{k => "lost"}];
heard({rebound, G, Kept}, #{g := G}) -> [#{k => "rebound", kept => Kept}];
heard({What, Socket}, #{sockets := Ks}) when What =:= resume; What =:= reattach ->
    [#{k => atom_to_list(What), i => I} || {I, Pid} <- lists:enumerate(Ks), Pid =:= Socket];
heard(_, _) -> [].

%% For people.
text(#{session := Id, community := G, lines := Lines}) ->
    [io_lib:format("session ~s and community ~b~n", [name(Id), G]) |
        [io_lib:format("~5b ~8b ms  ~s~n", [I, Ms, says(R)]) || {I, {Ms, R}} <- lists:enumerate(Lines)]].
name({session_id, Text}) -> binary:part(Text, 0, 8);
name(Other) -> io_lib:format("~0p", [Other]).
says(#{o := "takes", c := C, e := E}) -> [C, " takes ", E];
says(#{o := "freeze"}) -> "P freezes";
says(#{o := "moved"}) -> "P has moved";
says(#{o := "replay"}) -> "Q takes what P had kept";
says(#{o := "lets in", c := C, x := X}) -> [C, " lets ", X, " in"];
says(#{o := "is told", c := C}) -> [C, " is told that the session has moved"];
says(#{o := "leaves"}) -> "S1 is leaving";
says(#{o := "goes"}) -> "S1 ends";
says(#{o := "exports"}) -> "S1 hands itself over";
says(#{o := "arrives", linked := true}) -> "S2 starts, in the community";
says(#{o := "arrives"}) -> "S2 starts, without the community";
says(#{o := "joins", x := X}) -> [X, " asks to join"];
says(#{o := "let in", x := X, c := C}) -> [X, " is in ", C];
says(R = #{o := "hears", x := X}) -> [X, " gets ", what(R)];
says(R = #{o := "relayed"}) -> ["S2 gets ", what(R), " from S1"];
says(#{o := "comes back", k := I, n := N}) -> [conn(I), " opens on ", N, ", with RESUME"];
says(#{o := "answered", i := I, x := "refused"}) -> [conn(I), " is refused"];
says(#{o := "answered", i := I, x := X}) -> [conn(I), " is ", X, "'s"];
says(R = #{o := "gets", lost := true}) -> [says(R#{lost := false}), ", which the client never got"];
says(#{o := "gets", i := I, k := "event", e := E}) -> [conn(I), " gets ", E];
says(#{o := "gets", i := I, k := "gone"}) -> [conn(I), " is told that the community is unavailable"];
says(#{o := "gets", i := I, k := "back"}) -> [conn(I), " gets the community"];
says(#{o := "gets", i := I, k := K}) -> [conn(I), " is told: ", K];
says(#{o := "told gone", i := I}) -> [conn(I), " is told that its session is gone"];
says(#{o := "hangs up", i := I}) -> [conn(I), " ends"];
says(#{o := "other", text := T}) -> ["not in the model: ", T].
conn(I) -> ["connection ", integer_to_list(I)].
what(#{k := "event", e := E}) -> E;
what(#{k := "down"}) -> "the news that the community has moved";
what(#{k := "lost"}) -> "the news that the community is lost";
what(#{k := "rebound", kept := Kept}) -> ["the community's answer: ", atom_to_list(Kept)];
what(#{k := "done", kept := true}) -> "the end of the move, the community knows it";
what(#{k := "done"}) -> "the end of the move, the community does not know it";
what(#{k := "resume", i := I}) -> ["the RESUME of ", conn(I)];
what(#{k := "reattach", i := I}) -> ["the client's ", conn(I)].

%% The TLA+ module with these traces.
module(Traces) ->
    ["---- MODULE Traces ----\n\\* Written by formal/trace/gw_sessions.erl for SessionTrace.tla.\nEXTENDS Integers\n",
     "TracedEvents == ", gw_trace:set(lists:usort(lists:append([Es || #{events := Es} <- Traces]))),
     "\nTracedSockets == 1..", integer_to_list(1 + lists:max([1 | [N || #{sockets := N} <- Traces]])),
     "\nTraces == <<",
     lists:join(",", [["\n[events |-> ", gw_trace:set(Es), ", lines |-> <<",
        lists:join(",", [["\n  ", gw_trace:record(R)] || {_, R} <- Lines]), ">>]"] || #{events := Es, lines := Lines} <- Traces]),
     ">>\n====\n"].
