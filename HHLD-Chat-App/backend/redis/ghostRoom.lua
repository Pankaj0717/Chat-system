local key = KEYS[1]
local operation, roomId, channel = ARGV[1], ARGV[2], ARGV[3]
local input = cjson.decode(ARGV[4])
local clock = redis.call('TIME')
local now = tonumber(clock[1]) * 1000 + math.floor(tonumber(clock[2]) / 1000)

local function fail(status, message)
    return cjson.encode({status = status, message = message})
end

local function publish(event)
    event.roomId = roomId
    redis.call('PUBLISH', channel, cjson.encode(event))
end

local function snapshot(room)
    local participants = {}
    for _, member in pairs(room.members) do
        participants[#participants + 1] = member
    end
    table.sort(participants, function(a, b)
        if a.host ~= b.host then return a.host end
        return a.id < b.id
    end)
    return {
        id = roomId, name = room.name, shortCode = room.code, expiresAt = room.expiresAt,
        serverTime = now, version = room.version, participants = participants
    }
end

local function save(room)
    redis.call('SET', key, cjson.encode(room), 'PXAT', room.expiresAt)
end

if operation == 'create' then
    if redis.call('EXISTS', key, KEYS[2]) ~= 0 then return fail(409, 'Try creating the room again') end
    local room = {
        name = input.name, expiresAt = now + input.duration, verifier = input.verifier,
        members = {[input.credential] = input.member}, version = 1, code = input.code, requests = {}
    }
    save(room)
    redis.call('SET', KEYS[2], roomId, 'PXAT', room.expiresAt)
    return cjson.encode({room = snapshot(room), member = input.member})
end

local stored = redis.call('GET', key)
if not stored then return fail(410, 'This room has expired or ended') end
local room = cjson.decode(stored)
if now >= room.expiresAt then
    redis.call('DEL', key)
    return fail(410, 'This room has expired or ended')
end

if operation == 'codeRequest' then
    if redis.call('GET', KEYS[2]) ~= roomId then return fail(404, 'Room code unavailable') end
    local count = 0
    for id, request in pairs(room.requests) do
        if request.expiresAt <= now then room.requests[id] = nil
        elseif not request.denied and not request.ciphertext then count = count + 1 end
    end
    -- Bound storage even when approvals finish quickly.
    local total = 0
    for _ in pairs(room.requests) do total = total + 1 end
    if count >= 8 or total >= 32 then return fail(429, 'Too many room requests. Try again shortly.') end
    room.requests[input.requestId] = {
        nickname = input.nickname, guestKey = input.publicKey, credential = input.credential,
        expiresAt = math.min(now + 180000, room.expiresAt)
    }
    save(room)
    return '{"ok":true}'
end

local request = room.requests and room.requests[input.requestId]
if operation == 'codePoll' then
    if not request or request.expiresAt <= now or request.credential ~= input.credential then
        return fail(403, 'Room request unavailable')
    end
    return cjson.encode({
        hostKey = request.hostKey, denied = request.denied,
        iv = request.iv, ciphertext = request.ciphertext
    })
end

if operation == 'verifier' then
    return cjson.encode({verifier = room.verifier})
end
if operation == 'challenge' then
    redis.call('SET', KEYS[2], '1', 'PX', math.min(60000, room.expiresAt - now))
    return '{"ok":true}'
end
if operation == 'join' then
    if redis.call('DEL', KEYS[2]) ~= 1 then return fail(403, 'Invitation proof expired or already used') end
    local count = 0
    for _ in pairs(room.members) do count = count + 1 end
    if count >= 32 then return fail(409, 'This room is full') end
    room.members[input.credential] = input.member
    room.version = room.version + 1
    save(room)
    local view = snapshot(room)
    publish({type = 'ghost roster', room = view})
    return cjson.encode({room = view, member = input.member})
end

local member = room.members[input.credential]
if not member then return fail(403, 'Room access denied') end
if operation == 'codeList' or operation == 'codeHost' then
    if not member.host then return fail(403, 'Only the host can manage room requests') end
    if operation == 'codeList' then
        local requests = {}
        for id, pending in pairs(room.requests or {}) do
            if pending.expiresAt > now and not pending.denied and not pending.ciphertext then
                requests[#requests + 1] = {
                    id = id, nickname = pending.nickname, guestKey = pending.guestKey, hostKey = pending.hostKey
                }
            end
        end
        if #requests == 0 then return '{"requests":[]}' end
        return cjson.encode({requests = requests})
    end
    if not request or request.expiresAt <= now or request.denied or request.ciphertext then
        return fail(409, 'Room request unavailable')
    end
    if input.step == 'offer' and not request.hostKey then
        request.hostKey = input.publicKey
    elseif input.step == 'approve' and request.hostKey then
        request.iv = input.iv
        request.ciphertext = input.ciphertext
    elseif input.step == 'deny' then
        request.denied = true
    else
        return fail(409, 'Room request changed')
    end
    save(room)
    return '{"ok":true}'
end

if operation == 'get' then
    return cjson.encode({room = snapshot(room), member = member})
end
if operation == 'burn' then
    if not member.host then return fail(403, 'Only the host can burn this room') end
    redis.call('DEL', key)
    if KEYS[2] then redis.call('DEL', KEYS[2]) end
    publish({type = 'ghost ended'})
elseif operation == 'leave' then
    -- Leave an empty room joinable until its original expiration.
    room.members[input.credential] = nil
    room.version = room.version + 1
    save(room)
    local view = snapshot(room)
    publish({type = 'ghost left', memberId = member.id, room = view})
elseif operation == 'send' then
    publish({
        type = 'ghost message',
        message = {
            id = input.id, sender = member, iv = input.iv,
            ciphertext = input.ciphertext, createdAt = now
        }
    })
end
return '{"ok":true}'

