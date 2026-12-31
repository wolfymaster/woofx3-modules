/// <reference types="@woofx3/module-sdk/function-ctx" />

// Must match REQUESTS_KEY in song_request.js, which describes the value.
var REQUESTS_KEY = "song_requests";
var MAX_CAS_ATTEMPTS = 8;

// Spotify needs a moment after a skip, or after a song's last second, before it
// reports the next song.
var SONG_CHANGE_MS = 1000;

// Every path returns an object: the engine fails a scheduled run that returns nothing.
/** @param {import("@woofx3/module-sdk/function-ctx").Ctx} ctx */
function poll_current_track(ctx) {
    if (!ctx.oauth) {
        return { error: "this engine cannot connect Spotify" };
    }

    var playerResp;
    try {
        // The engine attaches the streamer's token and refreshes it, and throws
        // with its reason when it cannot.
        playerResp = ctx.oauth.request({
            integration: "spotify",
            url: "https://api.spotify.com/v1/me/player/currently-playing"
        });
    } catch (e) {
        var reason = String(e && e.message ? e.message : e);
        ctx.log.warn({ label: "spotify request failed", value: reason });
        return { error: reason };
    }
    if (playerResp && playerResp.status === 401) {
        return { error: "Failed to Authenticate to Spotify" };
    }

    if (!playerResp) {
        return { error: "no response from player API" };
    }

    // 204 means nothing is currently playing.
    if (playerResp.status === 204) {
        ctx.storage.set("current_track", null);
        return { isPlaying: false };
    }

    if (playerResp.status !== 200 || !playerResp.body) {
        ctx.log.warn({
            label: "spotify refused the current track",
            value: "HTTP " + playerResp.status + " " + JSON.stringify(playerResp.body)
        });
        return { error: "player API error", status: playerResp.status };
    }

    var item = playerResp.body.item;
    if (!item) {
        ctx.storage.set("current_track", null);
        return { isPlaying: false };
    }

    var removed = playerResp.body.is_playing && justStarted(ctx, playerResp.body) ? takeRequest(ctx, item.uri) : null;
    if (removed) {
        if (skipSong(ctx)) {
            // The song after this one may have been removed too.
            ctx.schedule.at("check_track", "next", Date.now() + SONG_CHANGE_MS);
            return { skipped: removed.name };
        }
        // Put it back and forget the current track, so the next check sees this
        // song start again and retries the skip.
        updateRequests(ctx, function (requests) { return [removed].concat(requests); });
        ctx.storage.set("current_track", null);
        return { error: "could not skip a removed song request" };
    }

    var artist = (item.artists && item.artists.length > 0) ? item.artists[0].name : null;
    var albumArt = (item.album && item.album.images && item.album.images.length > 0)
        ? item.album.images[0].url
        : null;

    var track = {
        uri: item.uri,
        title: item.name || null,
        artist: artist,
        albumArt: albumArt,
        progressMs: (playerResp.body.progress_ms !== null && playerResp.body.progress_ms !== undefined)
            ? playerResp.body.progress_ms
            : null,
        durationMs: item.duration_ms || 0,
        isPlaying: playerResp.body.is_playing || false
    };

    ctx.storage.set("current_track", JSON.stringify(track));

    if (track.isPlaying && readRequests(ctx.storage.get(REQUESTS_KEY)).some(function (r) { return r.removed; })) {
        var remainingMs = Math.max(0, track.durationMs - (track.progressMs || 0));
        ctx.schedule.at("check_track", "next", Date.now() + remainingMs + SONG_CHANGE_MS);
    }

    return track;
}

// False while the song seen by the last check is still playing. A song that
// went backwards counts as started again, as it does when played twice in a row.
function justStarted(ctx, player) {
    var stored = ctx.storage.get("current_track");
    var last = stored ? JSON.parse(stored) : null;
    return !(last && last.isPlaying && last.uri === player.item.uri && player.progress_ms >= last.progressMs);
}

// Drops the request for a song that started, with any before it: Spotify plays
// its queue in order, so those have had their turn. Returns the request when it
// was removed, for the caller to skip, or null.
// Of several requests for one song, a removed one goes first; it makes no
// difference to the stream which of them is skipped.
function takeRequest(ctx, uri) {
    var taken = null;
    var saved = updateRequests(ctx, function (requests) {
        taken = null;
        var matching = requests.filter(function (r) { return r.uri === uri; });
        if (matching.length === 0) {
            return null;
        }
        var removed = matching.filter(function (r) { return r.removed; })[0];
        if (removed) {
            removed.removed = matching[0].removed;
            matching[0].removed = true;
            taken = matching[0];
        }
        return requests.slice(requests.indexOf(matching[0]) + 1);
    });
    return saved ? taken : null;
}

// Must match updateRequests in song_request.js: each function file runs alone.
function updateRequests(ctx, change) {
    var stored = ctx.storage.get(REQUESTS_KEY);
    for (var attempt = 0; attempt < MAX_CAS_ATTEMPTS; attempt++) {
        var next = change(readRequests(stored));
        if (next === null) {
            return true;
        }
        var outcome = ctx.storage.compareAndSet(
            REQUESTS_KEY,
            stored === undefined ? null : stored,
            JSON.stringify(next),
            { clearOnSessionEnd: true }
        );
        if (outcome.swapped) {
            return true;
        }
        stored = outcome.current;
    }
    ctx.log.warn({ label: "song requests kept changing, so an update was dropped", value: attempt });
    return false;
}

function readRequests(stored) {
    return stored ? JSON.parse(stored) : [];
}

function skipSong(ctx) {
    try {
        var resp = ctx.oauth.request({
            integration: "spotify",
            url: "https://api.spotify.com/v1/me/player/next",
            method: "POST"
        });
        if (resp && resp.status >= 200 && resp.status < 300) {
            return true;
        }
        ctx.log.warn({
            label: "spotify refused to skip a removed song request",
            value: "HTTP " + (resp && resp.status) + " " + JSON.stringify(resp && resp.body)
        });
    } catch (e) {
        ctx.log.warn({ label: "spotify request failed", value: String(e && e.message ? e.message : e) });
    }
    return false;
}
