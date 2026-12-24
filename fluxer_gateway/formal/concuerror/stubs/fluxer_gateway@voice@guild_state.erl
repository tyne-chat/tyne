%% SPDX-License-Identifier: AGPL-3.0-or-later
%% In place of the request to the API that takes one person out of a call.
-module(fluxer_gateway@voice@guild_state).
-export([force_disconnect/4]).

%% Twice for the same connection is an error.
force_disconnect(_Guild, _Channel, _User, Connection) ->
    true = ets:insert_new(orders_disconnected, {Connection}),
    {ok, nil}.
