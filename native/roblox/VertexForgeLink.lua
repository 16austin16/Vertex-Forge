-- Vertex Forge Link (Roblox Studio plugin, installed by Vertex Forge: Roblox → Install Studio Plugin)
-- Shows the scene open in Vertex Forge live in this place, in Workspace.VertexForge.
-- In Vertex Forge turn on Roblox → Live Link to Studio, then click "Live Link" on the Vertex Forge toolbar here.
--   * Roblox parts made with Add → Roblox Part come in as real Parts (Block, Wedge, Corner Wedge, Cylinder,
--     Ball) with their size, colour and Roblox material. They are saved with the place like any part.
--   * Other meshes come in as MeshParts built here from the mesh (EditableMesh). They are a live preview:
--     for the final model use File → Export with the Roblox Studio preset and Studio's 3D Importer.
-- Vertex Forge only answers on this computer (localhost) and only while its live link is on.

local HttpService = game:GetService("HttpService")
local AssetService = game:GetService("AssetService")

local PORT = {{PORT}}
-- "localhost", not 127.0.0.1: Studio refuses requests to private IP addresses written as numbers
local BASE = "http://localhost:" .. PORT
local POLL = 0.5

local toolbar = plugin:CreateToolbar("Vertex Forge")
-- icons are copied into Studio's content folder by Vertex Forge (Install Studio Plugin, and each time the link turns on)
local linkButton = toolbar:CreateButton("VFLiveLink", "Show the Vertex Forge scene live in this place (turn on Roblox → Live Link to Studio in Vertex Forge first)", "rbxasset://textures/VertexForge/LiveLink.png", "Live Link")
local flipButton = toolbar:CreateButton("VFFlipFaces", "Turn the live meshes inside out (only if they show their inside)", "rbxasset://textures/VertexForge/FlipFaces.png", "Flip Faces")
linkButton.ClickableWhenViewportHidden = true
flipButton.ClickableWhenViewportHidden = true

local running = false
local rev = ""
local entries = {} -- Vertex Forge object id -> { kind, inst, sig, pieces = { [i] = { key, part, mapsSig } } }
local imageCache = {} -- map key -> EditableImage
local flip = plugin:GetSetting("VFFlip") == true

local function log(msg) print("[Vertex Forge] " .. msg) end
local function warnOnce(msg) warn("[Vertex Forge] " .. msg) end

local function folder()
	local f = workspace:FindFirstChild("VertexForge")
	if not f then
		f = Instance.new("Folder")
		f.Name = "VertexForge"
		f.Parent = workspace
	end
	return f
end

local function hint(err)
	err = tostring(err)
	if string.find(err, "not enabled") then
		return " → In Studio: File → Experience Settings → Security → turn on Allow HTTP Requests."
	elseif string.find(err, "ConnectFail") or string.find(err, "refused") or string.find(err, "HttpError") then
		return " → Open Vertex Forge and turn on Roblox → Live Link to Studio (port " .. PORT .. ")."
	end
	return ""
end

local function get(path)
	local ok, res = pcall(function()
		return HttpService:RequestAsync({ Url = BASE .. path, Method = "GET" })
	end)
	if not ok then return nil, tostring(res) end
	if not res.Success then return nil, "HTTP " .. tostring(res.StatusCode) end
	local ok2, data = pcall(function() return HttpService:JSONDecode(res.Body) end)
	if not ok2 then return nil, "bad answer from Vertex Forge" end
	if type(data) == "table" and data.error then return nil, tostring(data.error) end
	return data
end

-- ------------------------------------------------------------------ base64 → buffer
local B64 = {}
do
	local a = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
	for i = 1, 64 do B64[string.byte(a, i)] = i - 1 end
end
local function b64decode(s)
	local n = #s
	local pad = 0
	if string.sub(s, -2) == "==" then pad = 2 elseif string.sub(s, -1) == "=" then pad = 1 end
	local len = (n // 4) * 3 - pad
	local buf = buffer.create(len)
	local o = 0
	for i = 1, n, 4 do
		local a, b, c, d = string.byte(s, i, i + 3)
		local v = (B64[a] or 0) * 262144 + (B64[b] or 0) * 4096 + (B64[c] or 0) * 64 + (B64[d] or 0)
		if o < len then buffer.writeu8(buf, o, bit32.rshift(v, 16)) end
		if o + 1 < len then buffer.writeu8(buf, o + 1, bit32.band(bit32.rshift(v, 8), 255)) end
		if o + 2 < len then buffer.writeu8(buf, o + 2, bit32.band(v, 255)) end
		o += 3
	end
	return buf
end

-- ------------------------------------------------------------------ building
local function cframe(cf)
	return CFrame.new(cf[1], cf[2], cf[3], cf[4], cf[5], cf[6], cf[7])
end

local function setLook(p, o)
	p.Anchored = true
	pcall(function() p.Color = Color3.fromHex(o.color) end)
	pcall(function() p.Material = Enum.Material[o.material] end)
	p.Transparency = o.transparency or 0
end

local function image(key)
	if imageCache[key] then return imageCache[key] end
	local d, err = get("/vf/image?key=" .. key)
	if not d then warnOnce("map " .. key .. ": " .. err) return nil end
	local ok, img = pcall(function()
		local im = AssetService:CreateEditableImage({ Size = Vector2.new(d.w, d.h) })
		im:WritePixelsBuffer(Vector2.zero, Vector2.new(d.w, d.h), b64decode(d.rgba))
		return im
	end)
	if not ok then warnOnce("could not make a texture: " .. tostring(img)) return nil end
	imageCache[key] = img
	return img
end

local function surfaceAppearance(piece)
	local sa = Instance.new("SurfaceAppearance")
	local props = { color = "ColorMapContent", normal = "NormalMapContent", roughness = "RoughnessMapContent", metalness = "MetalnessMapContent" }
	for kind, prop in pairs(props) do
		local key = piece.maps[kind]
		if key then
			local img = image(key)
			if img then
				local ok, err = pcall(function() sa[prop] = Content.fromObject(img) end)
				if not ok then warnOnce(prop .. ": " .. tostring(err)) end
			end
		end
	end
	sa.AlphaMode = piece.alpha and Enum.AlphaMode.Transparency or Enum.AlphaMode.Overlay
	return sa
end

local function editableMesh(key)
	local d, err = get("/vf/mesh?key=" .. key)
	if not d then return nil, err end
	local ok, em = pcall(function()
		local m = AssetService:CreateEditableMesh()
		local V, U, N, T = d.verts, d.uvs, d.normals, d.tris
		local vid, uid, nid = {}, {}, {}
		for i = 0, #V // 3 - 1 do
			vid[i] = m:AddVertex(Vector3.new(V[3 * i + 1], V[3 * i + 2], V[3 * i + 3]))
			uid[i] = m:AddUV(Vector2.new(U[2 * i + 1], U[2 * i + 2]))
			nid[i] = m:AddNormal(Vector3.new(N[3 * i + 1], N[3 * i + 2], N[3 * i + 3]))
		end
		for t = 1, #T, 3 do
			local a, b, c = T[t], T[t + 1], T[t + 2]
			if flip then b, c = c, b end
			local f = m:AddTriangle(vid[a], vid[b], vid[c])
			m:SetFaceUVs(f, { uid[a], uid[b], uid[c] })
			m:SetFaceNormals(f, { nid[a], nid[b], nid[c] })
		end
		return m
	end)
	if not ok then
		return nil, tostring(em) .. " → In Studio: File → Experience Settings → Security → turn on Allow Mesh / Image APIs."
	end
	return em
end

local function meshPart(piece, collision)
	local em, err = editableMesh(piece.key)
	if not em then return nil, err end
	local content = Content.fromObject(em)
	local ok, mp = pcall(function()
		return AssetService:CreateMeshPartAsync(content, { CollisionFidelity = Enum.CollisionFidelity[collision] or Enum.CollisionFidelity.Default })
	end)
	if not ok then
		ok, mp = pcall(function() return AssetService:CreateMeshPartAsync(content, {}) end)
	end
	if not ok then return nil, tostring(mp) end
	pcall(function() mp.CollisionFidelity = Enum.CollisionFidelity[collision] end)
	return mp
end

-- ------------------------------------------------------------------ applying a scene state
local function destroy(e)
	if e and e.inst then e.inst:Destroy() end
end

local function applyPart(o, e, parent)
	if not e or e.kind ~= "part" or not e.inst or not e.inst:IsDescendantOf(parent) then
		destroy(e)
		local p = Instance.new("Part")
		p.TopSurface = Enum.SurfaceType.Smooth
		p.BottomSurface = Enum.SurfaceType.Smooth
		e = { kind = "part", inst = p }
	end
	local p = e.inst
	pcall(function() p.Shape = Enum.PartType[o.shape] end)
	p.Size = Vector3.new(o.size[1], o.size[2], o.size[3])
	p.CFrame = cframe(o.cf)
	setLook(p, o)
	p.Name = o.name
	p:SetAttribute("VFId", o.id)
	p.Parent = parent
	return e
end

local function applyMesh(o, e, parent)
	local keys = {}
	for i, pc in ipairs(o.pieces) do keys[i] = pc.key end
	local sig = table.concat(keys, ",") .. (flip and "|flip" or "") .. "|" .. tostring(o.collision)
	if not e or e.kind ~= "mesh" or e.sig ~= sig or not e.inst or not e.inst:IsDescendantOf(parent) then
		destroy(e)
		local holder
		if #o.pieces > 1 then
			holder = Instance.new("Model")
		end
		e = { kind = "mesh", sig = sig, pieces = {} }
		for i, pc in ipairs(o.pieces) do
			local mp, err = meshPart(pc, o.collision)
			if not mp then
				warnOnce(o.name .. ": " .. tostring(err))
				mp = Instance.new("Part") -- placeholder so the object is still there
				mp.Transparency = 0.5
				mp.Size = Vector3.new(1, 1, 1)
			end
			mp.Name = holder and (o.name .. "_" .. i) or o.name
			if holder then mp.Parent = holder end
			e.pieces[i] = { part = mp }
		end
		e.inst = holder or e.pieces[1].part
	end
	for i, pc in ipairs(o.pieces) do
		local slot = e.pieces[i]
		local mp = slot.part
		mp.CFrame = cframe(pc.cf)
		setLook(mp, pc)
		pcall(function() mp.DoubleSided = pc.doubleSided end)
		local mapsSig = pc.maps and HttpService:JSONEncode(pc.maps) .. tostring(pc.alpha) or ""
		if slot.mapsSig ~= mapsSig then
			local old = mp:FindFirstChildOfClass("SurfaceAppearance")
			if old then old:Destroy() end
			if pc.maps then surfaceAppearance(pc).Parent = mp end
			slot.mapsSig = mapsSig
		end
	end
	e.inst.Name = o.name
	e.inst:SetAttribute("VFId", o.id)
	e.inst.Parent = parent
	return e
end

local function apply(objects)
	local parent = folder()
	local seen = {}
	for _, o in ipairs(objects) do
		seen[o.id] = true
		local ok, res = pcall(function()
			if o.kind == "part" then return applyPart(o, entries[o.id], parent) end
			return applyMesh(o, entries[o.id], parent)
		end)
		if ok then entries[o.id] = res else warnOnce(o.name .. ": " .. tostring(res)) end
	end
	for id, e in pairs(entries) do
		if not seen[id] then destroy(e) entries[id] = nil end
	end
	-- drop textures no longer used
	local used = {}
	for _, o in ipairs(objects) do
		for _, pc in ipairs(o.pieces or {}) do
			for _, k in pairs(pc.maps or {}) do used[k] = true end
		end
	end
	for k, img in pairs(imageCache) do
		if not used[k] then pcall(function() img:Destroy() end) imageCache[k] = nil end
	end
end

local function missing()
	local parent = workspace:FindFirstChild("VertexForge")
	for _, e in pairs(entries) do
		if not parent or not e.inst or not e.inst:IsDescendantOf(parent) then return true end
	end
	return false
end

-- ------------------------------------------------------------------ loop
local function loop()
	local failures = 0
	local announced = false
	while running do
		if missing() then rev = "" end -- something was deleted here: rebuild it
		local d, err = get("/vf/state?rev=" .. HttpService:UrlEncode(rev))
		if not d then
			failures += 1
			if failures == 1 or failures % 40 == 0 then warnOnce("not connected: " .. err .. hint(err)) end
		else
			if failures > 0 or not announced then log("connected to Vertex Forge on port " .. PORT) announced = true end
			failures = 0
			if not d.same then
				local ok, e = pcall(apply, d.objects)
				if ok then rev = d.rev else warnOnce(tostring(e)) end
			end
		end
		task.wait(POLL)
	end
end

linkButton.Click:Connect(function()
	running = not running
	linkButton:SetActive(running)
	if running then
		rev = ""
		log("live link on")
		task.spawn(loop)
	else
		log("live link off (what is in Workspace.VertexForge stays)")
	end
end)

flipButton.Click:Connect(function()
	flip = not flip
	plugin:SetSetting("VFFlip", flip)
	flipButton:SetActive(flip)
	rev = "" -- rebuild the meshes
	for id, e in pairs(entries) do
		if e.kind == "mesh" then destroy(e) entries[id] = nil end
	end
	log(flip and "meshes flipped" or "meshes not flipped")
end)
flipButton:SetActive(flip)
