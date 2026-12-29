%% SPDX-License-Identifier: AGPL-3.0-or-later
%% Turns the facts of one community's move (gw_moves) into a trace for tla/MembershipTrace.tla.
%% A fact is {T0, T1, Ms, Where, What}: it happened between T0 and T1, on a clock that all facts
%% share, and Where is {Node, Pid}, or the person who got a frame.
-module(gw_trace).
-export([trace/4, trace/5, module/1, text/1]).
%% For gw_accounts and gw_sessions.
-export([ordered/2, record/1, set/1, value/1, other/3]).

%% How long the API waits for an answer, in ms (NatsGatewayRpcTransport.ts). A refusal after that is told to nobody.
-define(API_WAITS, 5000).

%% The old node ran the community before the new one came. The trace begins with the new node's first
%% fact and ends when that node counts the old one as gone. Each line is one record of the TLA+ module.
%% People: who got a frame, or `served`, who stands for everybody and gets an event when the copy that
%% serves the community takes it. Slack: by how much the times of two nodes may differ.
trace(Facts, G, Nodes, People) -> trace(Facts, G, Nodes, People, 0).
trace(Facts0, G, {Old, New}, People, Slack) ->
    Facts = lists:sort([{T1, T0, Ms, Where, F} || {T0, T1, Ms, Where, F} <- Facts0, about(F, G)]),
    {Before, After} = lists:splitwith(fun({_, _, _, {N, _}, _}) -> N =/= New; (_) -> true end, Facts),
    Roles = maps:from_list([{{N, Pid}, role(N, Old, Origin)}
        || {_, _, _, {N, _}, {shard, _, _, {running, Origin, Pid}}} <- Facts]),
    Entry = lists:last([none | [E || {_, _, _, {N, _}, {shard, _, _, E}} <- Before, N =:= Old]]),
    %% An event that was sent twice cannot be told from its double.
    Asked = lists:usort([{K, Where} || {_, _, _, Where, {asked, _, Ks}} <- After, K <- Ks]),
    Keys = [K || {K, _} <- Asked],
    S0 = #{old => Old, new => New, roles => Roles, twice => Keys -- lists:usort(Keys), events => #{}, asking => #{},
           %% When the API first asked for each event.
           since => lists:foldr(fun({_, _, Ms, _, {asked, _, Ks}}, Acc) -> maps:merge(Acc, maps:from_keys(Ks, Ms)); (_, Acc) -> Acc end, #{}, After),
           people => maps:from_list(lists:zip(People, lists:seq(1, length(People)))),
           %% What the trace has said so far of the two nodes.
           entry => #{Old => Entry, New => none}, sees => #{Old => false, New => false}, met => [], moved => false, over => After =:= [],
           %% What the new node's copy has taken but not passed on yet, as it waits for the replay.
           replayed => false, held => []},
    {Lines, #{events := Events}} = lists:foldl(fun({T1, T0, Ms, Where, F}, {Acc, S}) ->
        {Found, S1} = line(F, Where, {T0, T1}, S#{now => Ms}),
        N = case Where of {Node, _} -> Node; person -> person end,
        {[case L of {At, R} -> {At, Ms, N, R}; R -> {{T0, T1}, Ms, N, R} end || L <- Found] ++ Acc, S1}
    end, {[], S0}, After),
    #{community => G,
      %% Whose the community is once the new node counts both. For some milliseconds before, it takes itself for the
      %% owner of all.
      moves => case [x || {_, _, _, {N, _}, {view, _, Up, Owner, _}} <- After, N =:= New, Owner =:= Old, lists:member(Old, Up), lists:member(New, Up)] of
          [] -> join; _ -> drain end,
      p => case Entry of none -> "stopped"; {loading, _, _} -> "loading"; {running, _, _} -> "serving" end,
      people => length(People),
      %% How each request ended, and how often each person got the event.
      ends => maps:from_list([{E, {lists:member(true, Oks),
                                   [length([x || {_, _, _, #{o := "frame", e := E1, s := S}} <- Lines, E1 =:= E, S =:= I])
                                       || I <- lists:seq(1, length(People))]}}
                  || E <- maps:values(Events), Oks <- [[Ok || {_, _, _, #{o := "ran", e := E1, ok := Ok}} <- Lines, E1 =:= E]], Oks =/= []]),
      lines => ordered(lists:sort(Lines), Slack)}.

about({take, _}, _) -> true;
about({frame, _, _}, _) -> true;
about(F, G) -> element(2, F) =:= G.

role(Old, Old, _) -> "P";
role(_, _, transferred) -> "Q";
role(_, _, fetched) -> "C".

%% w: the lines before a line that may as well have come after it. u: the last line that may come before it.
ordered(Lines, Slack) ->
    Numbered = lists:enumerate(Lines),
    With = [{I, [J || {J, {{_, U1}, _, N1, _}} <- lists:sublist(Numbered, I - 1), U1 + (if N =:= N1 -> 0; true -> Slack end) >= T0]}
        || {I, {{T0, _}, _, N, _}} <- Numbered],
    [{Ms, R#{w => W, u => lists:max([I | [J || {J, Js} <- With, lists:member(I, Js)]])}}
        || {{I, W}, {_, Ms, _, R}} <- lists:zip(With, Lines)].

line({asked, _, Ks}, Where, {T0, _}, S = #{asking := Asking}) -> {[], S#{asking := Asking#{Where => {T0, Ks}}}};
line({forward, _, To, Ks}, Where, {_, T1}, S) -> enter(To, Ks, Where, T1, S);
line({run, _, Ks}, Where = {N, _}, {_, T1}, S) -> enter(N, Ks, Where, T1, S);
line({ran, _, Ks, Result}, _, {_, T1}, S = #{events := Events, since := Since, now := Now}) ->
    {[{{T1, T1}, case Result of
        ok -> #{o => "ran", e => maps:get(K, Events), ok => true};
        _ when Now - map_get(K, Since) >= ?API_WAITS -> #{o => "gives up", e => maps:get(K, Events)};
        _ -> #{o => "ran", e => maps:get(K, Events), ok => false}
     end} || K <- Ks, is_map_key(K, Events)], S};
line({frame, Who, K}, _, _, S = #{people := People}) ->
    {[#{o => "frame", e => E, s => maps:get(Who, People)} || E <- known([K], S), is_map_key(Who, People)], S};
line({take, What}, Where, _, S = #{roles := Roles}) -> takes(maps:get(Where, Roles, none), What, S);
line(_, _, _, S = #{over := true}) -> {[], S};
line({view, _, Up, Owner, Allowed}, {N, _}, _, S = #{old := Old, new := New, sees := Sees, met := Met, entry := Entries, moved := Moved}) ->
    Peer = case N of Old -> New; New -> Old end,
    Now = case N of Old -> Owner =:= New andalso lists:member(New, Up); New -> Allowed end,
    Runs = not Moved andalso case Entries of #{Old := {running, _, _}} -> true; _ -> false end,
    case {lists:member(N, Met), lists:member(Peer, Up)} of
        {true, false} when N =:= New, not Runs -> {[], S#{over := true}};
        {true, false} -> {[other(N, lost, Peer)], S#{met := Met -- [N]}};
        {false, true} -> seen(N, Now, S#{met := [N | Met], sees := Sees});
        _ -> seen(N, Now, S)
    end;
line({cold_load, _}, {N, _}, _, S = #{new := New}) -> {[#{o => "B loads"} || N =:= New], S};
line({shard, _, Kind, Now}, {N, _}, _, S = #{old := Old, entry := Entries, moved := Moved}) ->
    Was = maps:get(N, Entries),
    {case N of
         Old when Was =:= Now -> [];
         Old when Kind =:= stopped, Moved -> [];
         Old -> [on_old(Kind, Was, Now)];
         _ -> on_new(Kind, Was, Now)
     end, S#{entry := Entries#{N := Now}}}.

seen(N, Now, S = #{old := Old, sees := Sees}) ->
    case Sees of
        #{N := Now} -> {[], S};
        _ -> {[#{o => case N of Old -> "A sees B"; _ -> "B sees A" end, ok => Now}], S#{sees := Sees#{N := Now}}}
    end.

%% A request enters where a node first asks for the owner and finds one, however long that takes. When it
%% was refused and asks once more (fork/guild_moved_on.gleam), it is the same request.
enter(To, Ks, Where = {N, _}, T1, S = #{old := Old, asking := Asking, twice := Twice, events := Events, over := Over}) ->
    Side = fun(Old1) when Old1 =:= Old -> "A"; (_) -> "B" end,
    case Asking of
        #{Where := {T0, Ks}} when not Over ->
            New = lists:enumerate(map_size(Events) + 1, [K || K <- Ks -- Twice, not is_map_key(K, Events)]),
            Named = [{K, "e" ++ integer_to_list(I)} || {I, K} <- New],
            {[{{T0, T1}, #{o => O, e => E, n => Side(N), to => Side(To)}}
                || {O, Es} <- [{"enter", [E || {_, E} <- Named]}, {"asks again", known(Ks, S)}], E <- Es],
             S#{asking := maps:remove(Where, Asking), events := maps:merge(Events, maps:from_list(Named))}};
        _ -> {[], S}
    end.
known(Ks, #{events := Events}) -> [maps:get(K, Events) || K <- Ks, is_map_key(K, Events)].

on_old(_, none, {loading, fetched, false}) -> #{o => "A loads"};
on_old(started, {loading, fetched, false}, {running, fetched, _}) -> #{o => "A loaded"};
on_old(started, {loading, fetched, false}, none) -> #{o => "A dropped"};
on_old(stopped, {running, _, _}, none) -> #{o => "P stops"};
on_old(Kind, Was, Now) -> other("A", Kind, {Was, Now}).

%% A message that changed nothing on the new node's shard is of interest only when the model has a step for it.
on_new(Kind, Was, Now) ->
    Always = lists:member(Kind, [started, start_transferred, abort_transfer, running_elsewhere]),
    Known = Always orelse Kind =:= start_or_lookup orelse Kind =:= join,
    if
        Was =:= Now, not Always -> [];
        not Known -> [other("B", Kind, {Was, Now})];
        true ->
            {Is, X} = case Now of
                none -> {["none"], false};
                {loading, fetched, T} -> {["probing", "loading"], T};
                {loading, transferred, T} -> {["arriving"], T};
                {loading, abandoned, T} -> {["abandoned"], T};
                {running, _, _} -> {["running"], false}
            end,
            [#{o => "B " ++ atom_to_list(Kind), is => Is, x => X}]
    end.

takes(none, _, S) -> {[], S};
takes(Role, {events, Ks}, S = #{replayed := Replayed, held := Held}) ->
    Took = [#{o => Role ++ " takes", e => E} || E <- known(Ks, S)],
    if
        Role =:= "Q", not Replayed -> {Took, S#{held := Held ++ Ks}};
        true -> {Took ++ served(Ks, S), S}
    end;
takes("P", moved, S) -> {[#{o => "P moved"}], S#{moved := true}};
takes("P", freeze, S) -> {[#{o => "P freeze"}], S};
takes("P", unfreeze, S) -> {[#{o => "P unfreeze"}], S};
takes("P", K, S) when K =:= shutdown; K =:= disown -> {[other("P", K, taken)], S};
takes("Q", {replay, _}, S = #{held := Held}) -> {[#{o => "Q replay"} | served(Held, S)], S#{replayed := true}};
takes(_, _, S) -> {[], S}.

served(Ks, S = #{people := People}) -> [#{o => "frame", e => E, s => P} || #{served := P} <- [People], E <- known(Ks, S)].

%% Something the model has no word for. No step matches it, so it ends the check of its trace.
other(Who, Kind, What) -> #{o => "other", text => lists:flatten(io_lib:format("~s ~0p ~0p", [Who, Kind, What]))}.

%% For people.
text(#{community := G, moves := Moves, p := P, lines := Lines}) ->
    [io_lib:format("community ~b, which moves at the ~s; on the old node at the start: ~s~n", [G, Moves, P]) |
        [io_lib:format("~5b ~8b ms  ~s~n", [I, Ms, says(R)]) || {I, {Ms, R}} <- lists:enumerate(Lines)]].
says(#{o := "enter", e := E, n := N, to := To}) -> [E, " enters at ", N, ", for ", To];
says(#{o := "asks again", e := E, n := N, to := To}) -> [E, " asks again at ", N, ", for ", To];
says(#{o := "ran", e := E, ok := Ok}) -> [E, case Ok of true -> " is answered ok"; false -> " is refused" end];
says(#{o := "gives up", e := E}) -> [E, " is refused, after the API gave up on it"];
says(#{o := "frame", e := E, s := P}) -> ["person ", integer_to_list(P), " gets ", E];
says(#{o := "other", text := T}) -> ["not in the model: ", T];
says(#{o := O, is := Is, x := X}) -> [O, " -> ", lists:join(" or ", Is), case X of true -> ", a transfer waits"; false -> "" end];
says(#{o := O, e := E}) -> [O, " ", E];
says(#{o := O, ok := false}) -> [O, " no more"];
says(#{o := O}) -> O.

%% The TLA+ module with these traces.
module(Traces) ->
    Most = fun(F) -> lists:max([0 | [F(T) || T <- Traces]]) end,
    ["---- MODULE Traces ----\n\\* Written by formal/trace/gw_trace.erl for MembershipTrace.tla.\nEXTENDS Integers\n",
     "TracedEvents == ", set(["e" ++ integer_to_list(I) || I <- lists:seq(1, Most(fun(#{lines := Ls}) ->
         length([x || {_, #{o := "enter"}} <- Ls]) end))]),
     "\nTracedPeople == ", set(lists:seq(1, Most(fun(#{people := N}) -> N end))),
     "\nTraces == <<",
     lists:join(",", [["\n[p |-> ", value(P), ", drain |-> ", value(Moves =:= drain), ", people |-> ", set(lists:seq(1, People)),
        ", ends |-> ", ends(maps:to_list(Ends)), ", lines |-> <<",
        lists:join(",", [["\n  ", record(R)] || {_, R} <- Lines]), ">>]"]
        || #{moves := Moves, p := P, people := People, ends := Ends, lines := Lines} <- Traces]),
     ">>\n====\n"].

record(R) ->
    ["[", lists:join(", ", [[atom_to_list(K), " |-> ", if K =:= is; K =:= w; K =:= ps -> set(V); true -> value(V) end]
        || {K, V} <- lists:sort(maps:to_list(maps:remove(text, R)))]), "]"].
ends([]) -> "<<>>";
ends(L) -> ["[", lists:join(", ", [[E, " |-> [ok |-> ", value(Ok), ", got |-> <<", lists:join(",", [value(X) || X <- Got]), ">>]"]
    || {E, {Ok, Got}} <- L]), "]"].
set(L) -> ["{", lists:join(",", [value(X) || X <- L]), "}"].
value(V) when is_integer(V) -> integer_to_list(V);
value(true) -> "TRUE";
value(false) -> "FALSE";
value(V) -> [$", V, $"].
