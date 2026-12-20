-- Vertex Forge Link (Roblox Studio plugin, installed by Vertex Forge: Roblox → Install Studio Plugin)
-- Shows the scene open in Vertex Forge live in this place, in Workspace.VertexForge.
-- In Vertex Forge turn on Roblox → Live Link to Studio, then click "Live Link" on the Vertex Forge toolbar here.
--   * Roblox parts made with Add → Roblox Part come in as real Parts (Block, Wedge, Corner Wedge, Cylinder,
--     Ball) with their size, colour and Roblox material. They are saved with the place like any part.
--   * Other meshes come in as a live preview built here (EditableMesh), which Roblox does not save.
--     "Keep" uploads a mesh and its textures to Roblox and turns it into a real MeshPart that is saved with
--     the place and stays linked: move it in Vertex Forge and it moves here; change its shape or textures and
--     the live preview shows the change until you click Keep again, which swaps the new version into the
--     same MeshPart (its name, scripts, children and attributes stay).
--   * Objects marked as accessories in Vertex Forge (Roblox → Avatar) are kept as an Accessory: a MeshPart
--     named Handle with the right attachment (HatAttachment, FaceFrontAttachment…), ready for the
--     Accessory Fitting Tool.
-- Vertex Forge only answers on this computer (localhost) and only while its live link is on.

local HttpService = game:GetService("HttpService")
local AssetService = game:GetService("AssetService")
local Selection = game:GetService("Selection")
local ChangeHistoryService = game:GetService("ChangeHistoryService")
local StudioService = game:GetService("StudioService")

local PORT = {{PORT}}
-- "localhost", not 127.0.0.1: Studio refuses requests to private IP addresses written as numbers
local BASE = "http://localhost:" .. PORT
local POLL = 0.5

local toolbar = plugin:CreateToolbar("Vertex Forge")
-- icons are copied into Studio's content folder by Vertex Forge (Install Studio Plugin, and each time the link turns on)
local linkButton = toolbar:CreateButton("VFLiveLink", "Show the Vertex Forge scene live in this place (turn on Roblox → Live Link to Studio in Vertex Forge first)", "rbxasset://textures/VertexForge/LiveLink.png", "Live Link")
local keepButton = toolbar:CreateButton("VFKeep", "Upload the selected linked meshes and their textures to Roblox and keep them in this place (with nothing selected: every mesh changed since its last Keep). Each Keep is a new upload.", "rbxasset://textures/VertexForge/Keep.png", "Keep")
local flipButton = toolbar:CreateButton("VFFlipFaces", "Turn the live meshes inside out (only if they show their inside)", "rbxasset://textures/VertexForge/FlipFaces.png", "Flip Faces")
linkButton.ClickableWhenViewportHidden = true
keepButton.ClickableWhenViewportHidden = true
flipButton.ClickableWhenViewportHidden = true

local running = false
local keeping = false
local rev = ""
-- Vertex Forge object id ->
--   part: { kind = "part", inst }
--   mesh: { kind = "mesh", sig, last (latest state), kept (saved MeshPart or Model), keptSig,
--           preview (live, not saved), previewSig, slots = { [i] = { part, mapsSig } } }
local entries = {}
local imageCache = {} -- map key -> EditableImage (live preview)
local flip = plugin:GetSetting("VFFlip") == true
local told = {}

local function log(msg) print("[Vertex Forge] " .. msg) end
local function warnOnce(msg) warn("[Vertex Forge] " .. msg) end
local function tellOnce(key, msg)
	if not told[key] then told[key] = true log(msg) end
end

local function folder()
	local f = workspace:FindFirstChild("VertexForge")
	if not f then
		f = Instance.new("Folder")
		f.Name = "VertexForge"
		f.Parent = workspace
	end
	return f
end

local function alive(inst)
	return inst ~= nil and inst.Parent ~= nil and inst:IsDescendantOf(game)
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
local MAP_PROPS = { color = "ColorMapContent", normal = "NormalMapContent", roughness = "RoughnessMapContent", metalness = "MetalnessMapContent" }
local MAP_PROPS_OLD = { color = "ColorMap", normal = "NormalMap", roughness = "RoughnessMap", metalness = "MetalnessMap" }

local function cframe(cf)
	return CFrame.new(cf[1], cf[2], cf[3], cf[4], cf[5], cf[6], cf[7])
end

local function setLook(p, o)
	p.Anchored = true
	pcall(function() p.Color = Color3.fromHex(o.color) end)
	pcall(function() p.Material = Enum.Material[o.material] end)
	p.Transparency = o.transparency or 0
end

local function editableImage(key, size)
	local d, err = get("/vf/image?key=" .. key .. (size and ("&size=" .. size) or ""))
	if not d then return nil, "map " .. key .. ": " .. err end
	local ok, img = pcall(function()
		local im = AssetService:CreateEditableImage({ Size = Vector2.new(d.w, d.h) })
		im:WritePixelsBuffer(Vector2.zero, Vector2.new(d.w, d.h), b64decode(d.rgba))
		return im
	end)
	if not ok then return nil, "could not make a texture: " .. tostring(img) end
	return img
end

local function image(key)
	if imageCache[key] then return imageCache[key] end
	local img, err = editableImage(key)
	if not img then warnOnce(err) return nil end
	imageCache[key] = img
	return img
end

local function surfaceAppearance(piece)
	local sa = Instance.new("SurfaceAppearance")
	for kind, prop in pairs(MAP_PROPS) do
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

local function meshPartFrom(content, collision)
	local fid = Enum.CollisionFidelity[collision] or Enum.CollisionFidelity.Default
	local ok, mp = pcall(function() return AssetService:CreateMeshPartAsync(content, { CollisionFidelity = fid }) end)
	if not ok then
		ok, mp = pcall(function() return AssetService:CreateMeshPartAsync(content, {}) end)
	end
	if not ok then return nil, tostring(mp) end
	pcall(function() mp.CollisionFidelity = fid end)
	return mp
end

local function liveMeshPart(piece, collision)
	local em, err = editableMesh(piece.key)
	if not em then return nil, err end
	return meshPartFrom(Content.fromObject(em), collision)
end

-- every BasePart of a kept object, in piece order (a single MeshPart, or a Model of MeshParts with VFPiece)
local function keptPieces(inst)
	if inst:IsA("BasePart") then return { inst } end
	if inst:IsA("Accessory") then
		local h = inst:FindFirstChild("Handle")
		return h and { h } or {}
	end
	local list = {}
	for _, c in ipairs(inst:GetChildren()) do
		local i = c:GetAttribute("VFPiece")
		if i and c:IsA("BasePart") then list[i] = c end
	end
	return list
end

-- hide the kept copy while its live preview shows newer edits (LocalTransparencyModifier is not saved)
local function setHidden(inst, hidden)
	if not alive(inst) then return end
	for _, p in ipairs(keptPieces(inst)) do p.LocalTransparencyModifier = hidden and 1 or 0 end
end

local function noSave(inst)
	inst.Archivable = false
	for _, d in ipairs(inst:GetDescendants()) do d.Archivable = false end
end

-- ------------------------------------------------------------------ applying a scene state
local function dropPreview(e)
	if e.preview then e.preview:Destroy() end
	e.preview, e.previewSig, e.slots = nil, nil, nil
end

local function applyPart(o, e)
	if not e or e.kind ~= "part" or not alive(e.inst) then
		if e and e.kind == "part" and e.inst then e.inst:Destroy() end
		if e and e.kind == "mesh" then dropPreview(e) end
		local p = Instance.new("Part")
		p.TopSurface = Enum.SurfaceType.Smooth
		p.BottomSurface = Enum.SurfaceType.Smooth
		p.Parent = folder()
		e = { kind = "part", inst = p }
	end
	local p = e.inst
	pcall(function() p.Shape = Enum.PartType[o.shape] end)
	p.Size = Vector3.new(o.size[1], o.size[2], o.size[3])
	p.CFrame = cframe(o.cf)
	setLook(p, o)
	p.Name = o.name
	p:SetAttribute("VFId", o.id)
	p:SetAttribute("VFPart", true)
	return e
end

local function meshSig(o)
	local parts = {}
	for i, pc in ipairs(o.pieces) do
		parts[i] = pc.key .. "/" .. (pc.maps and HttpService:JSONEncode(pc.maps) .. tostring(pc.alpha) or "-")
	end
	local acc = o.accessory and ("|acc:" .. o.accessory.type .. ":" .. o.accessory.attachment) or ""
	return table.concat(parts, ",") .. (flip and "|flip" or "") .. "|" .. tostring(o.collision) .. acc
end

-- position and look of the kept copy (saved straight away: these need no upload)
local function placeKept(e, o)
	local list = keptPieces(e.kept)
	for i, pc in ipairs(o.pieces) do
		local mp = list[i]
		if mp then
			mp.CFrame = cframe(pc.cf)
			setLook(mp, pc)
			pcall(function() mp.DoubleSided = pc.doubleSided end)
		end
	end
	-- an accessory's attachment: where it is worn, relative to the Handle (the body stands upright, facing -Z)
	local acc = o.accessory
	if acc and e.kept:IsA("Accessory") and list[1] then
		local handle = list[1]
		handle.CanCollide = false
		local att = handle:FindFirstChild(acc.attachment)
		if not att or not att:IsA("Attachment") then
			for _, c in ipairs(handle:GetChildren()) do
				if c:IsA("Attachment") and c:GetAttribute("VFAttachment") then c:Destroy() end
			end
			att = Instance.new("Attachment")
			att.Name = acc.attachment
			att:SetAttribute("VFAttachment", true)
			att.Parent = handle
		end
		att.CFrame = handle.CFrame:ToObjectSpace(CFrame.new(acc.at[1], acc.at[2], acc.at[3]))
		pcall(function() e.kept.AccessoryType = Enum.AccessoryType[acc.type] end)
	end
end

local function buildPreview(o, e)
	dropPreview(e)
	local holder = #o.pieces > 1 and Instance.new("Model") or nil
	e.slots = {}
	for i, pc in ipairs(o.pieces) do
		local mp, err = liveMeshPart(pc, o.collision)
		if not mp then
			warnOnce(o.name .. ": " .. tostring(err))
			mp = Instance.new("Part") -- placeholder so the object is still there
			mp.Transparency = 0.5
			mp.Size = Vector3.new(1, 1, 1)
		end
		mp.Name = holder and (o.name .. "_" .. i) or o.name
		if holder then mp.Parent = holder end
		e.slots[i] = { part = mp }
	end
	e.preview = holder or e.slots[1].part
	e.previewSig = e.sig
end

local function applyMesh(o, e)
	if not e or e.kind ~= "mesh" then
		if e and e.inst then e.inst:Destroy() end
		e = { kind = "mesh" }
	end
	e.last = o
	e.sig = meshSig(o)
	if e.kept and not alive(e.kept) then e.kept, e.keptSig = nil, nil end

	if e.kept and e.keptSig == e.sig then
		-- the kept copy is up to date: show it, no preview
		dropPreview(e)
		placeKept(e, o)
		setHidden(e.kept, false)
		e.kept.Name = o.name
		return e
	end

	if e.kept then
		setHidden(e.kept, true)
		placeKept(e, o) -- it still follows moves, so it is in place if you save now
		tellOnce("edited:" .. o.id, o.name .. " changed in Vertex Forge: showing the live version. Click Keep to save it in the place (until then the place keeps the last kept version).")
	end
	if not e.preview or not alive(e.preview) or e.previewSig ~= e.sig then buildPreview(o, e) end
	for i, pc in ipairs(o.pieces) do
		local slot = e.slots[i]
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
	e.preview.Name = o.name
	e.preview:SetAttribute("VFId", o.id)
	e.preview:SetAttribute("VFPreview", true)
	noSave(e.preview) -- Roblox would save it as an empty mesh
	e.preview.Parent = (e.kept and e.kept.Parent) or folder()
	return e
end

local function apply(objects)
	local seen = {}
	for _, o in ipairs(objects) do
		seen[o.id] = true
		local ok, res = pcall(function()
			if o.kind == "part" then return applyPart(o, entries[o.id]) end
			return applyMesh(o, entries[o.id])
		end)
		if ok then entries[o.id] = res else warnOnce(o.name .. ": " .. tostring(res)) end
	end
	for id, e in pairs(entries) do
		if not seen[id] then
			if e.kind == "part" then
				if e.inst then e.inst:Destroy() end
			else
				dropPreview(e)
				if alive(e.kept) then
					setHidden(e.kept, false)
					tellOnce("gone:" .. id, e.kept.Name .. " was deleted in Vertex Forge. Its kept copy stays in this place: delete it here if you don't want it.")
				end
			end
			entries[id] = nil
		end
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
	for _, e in pairs(entries) do
		if e.kind == "part" and not alive(e.inst) then return true end
		if e.kind == "mesh" then
			if e.preview and not alive(e.preview) then return true end
			if e.kept and not alive(e.kept) then return true end
		end
	end
	return false
end

-- Find what earlier sessions left in this place: kept meshes and Roblox parts stay linked by their VFId.
local function scanPlace()
	local stale = 0
	for _, d in ipairs(workspace:GetDescendants()) do
		local id = d:GetAttribute("VFId")
		if id and not entries[id] and d.Parent then
			if d:GetAttribute("VFKept") then
				entries[id] = { kind = "mesh", kept = d, keptSig = d:GetAttribute("VFKept") }
			elseif d:IsA("Part") and (d:GetAttribute("VFPart") or d.ClassName == "Part") and not d:GetAttribute("VFPreview") then
				entries[id] = { kind = "part", inst = d }
			elseif (d:IsA("MeshPart") or d:IsA("Model")) and not d:GetAttribute("VFPiece") then
				d:Destroy() -- a live preview saved by an older version of this plugin: Roblox kept it without its mesh
				stale += 1
			end
		end
	end
	if stale > 0 then log("removed " .. stale .. " empty preview mesh(es) saved by an older version of this plugin") end
end

-- ------------------------------------------------------------------ Keep (upload and swap in)
local function creator()
	if game.CreatorType == Enum.CreatorType.Group and game.CreatorId > 0 then
		return game.CreatorId, Enum.AssetCreatorType.Group
	end
	return StudioService:GetUserId(), Enum.AssetCreatorType.User
end

local function upload(obj, assetType, name)
	local id, kind = creator()
	local params = { Name = string.sub(name, 1, 50), Description = "Made in Vertex Forge", CreatorId = id, CreatorType = kind }
	local ok, result, value = pcall(function() return AssetService:CreateAssetAsync(obj, assetType, params) end)
	if not ok then return nil, tostring(result) end
	if result ~= Enum.CreateAssetResult.Success then return nil, tostring(result) .. (value and (": " .. tostring(value)) or "") end
	return value
end

-- uploaded maps, remembered between sessions: map key (+ creator) -> asset id
local imageAssets = plugin:GetSetting("VFImageAssets") or {}

local function uploadedImage(key, name)
	local cid = creator()
	local ck = key .. "@" .. tostring(cid)
	if imageAssets[ck] then return imageAssets[ck] end
	local img, err = editableImage(key, "full")
	if not img then return nil, err end
	local id, uerr = upload(img, Enum.AssetType.Image, name)
	pcall(function() img:Destroy() end)
	if not id then return nil, uerr end
	imageAssets[ck] = id
	plugin:SetSetting("VFImageAssets", imageAssets)
	return id
end

local function keptAppearance(pc, name)
	local sa = Instance.new("SurfaceAppearance")
	for kind, prop in pairs(MAP_PROPS) do
		local key = pc.maps[kind]
		if key then
			local id, err = uploadedImage(key, name .. " " .. kind)
			if not id then sa:Destroy() return nil, kind .. " map: " .. tostring(err) end
			local uri = "rbxassetid://" .. tostring(id)
			local ok = pcall(function() sa[prop] = Content.fromUri(uri) end)
			if not ok then
				local ok2, err2 = pcall(function() sa[MAP_PROPS_OLD[kind]] = uri end)
				if not ok2 then sa:Destroy() return nil, prop .. ": " .. tostring(err2) end
			end
		end
	end
	sa.AlphaMode = pc.alpha and Enum.AlphaMode.Transparency or Enum.AlphaMode.Overlay
	return sa
end

-- move what the user added to the old kept copy (scripts, welds, attachments…) onto the new one
local function moveExtras(from, to)
	for _, c in ipairs(from:GetChildren()) do
		local ours = c:GetAttribute("VFPiece") or c:IsA("SurfaceAppearance") or c:GetAttribute("VFAttachment") or (from:IsA("Accessory") and c.Name == "Handle" and c:IsA("BasePart"))
		if not ours then c.Parent = to end
	end
	for _, a in ipairs({ "VFId", "VFKept", "VFPiece", "VFPart", "VFPreview" }) do from:SetAttribute(a, nil) end
	for name, v in pairs(from:GetAttributes()) do to:SetAttribute(name, v) end
end

local function keepOne(e)
	local o = e.last
	-- 1. upload every piece and its maps; change nothing in the place until all of them worked
	local new = {}
	local function fail(msg)
		for _, n in ipairs(new) do n.part:Destroy() if n.sa then n.sa:Destroy() end end
		return false, msg
	end
	for i, pc in ipairs(o.pieces) do
		local label = #o.pieces > 1 and (o.name .. " " .. i) or o.name
		local em, err = editableMesh(pc.key)
		if not em then return fail(err) end
		local id, uerr = upload(em, Enum.AssetType.Mesh, label)
		pcall(function() em:Destroy() end)
		if not id then return fail("mesh upload: " .. tostring(uerr)) end
		local mp, merr = meshPartFrom(Content.fromAssetId(id), o.collision)
		if not mp then return fail("uploaded mesh " .. id .. ", but could not use it: " .. tostring(merr)) end
		local sa
		if pc.maps then
			local saErr
			sa, saErr = keptAppearance(pc, label)
			if not sa then mp:Destroy() return fail(saErr) end
		end
		new[i] = { part = mp, sa = sa }
	end

	-- 2. swap the new version in
	local old = alive(e.kept) and e.kept or nil
	local oldList = old and keptPieces(old) or {}
	local wantAcc = o.accessory ~= nil and #new == 1
	if o.accessory and #new > 1 then warnOnce(o.name .. ": an accessory must be one mesh with one material, so it is kept as a Model, not an Accessory") end
	local oldKind = old and (old:IsA("Accessory") and "acc" or old:IsA("BasePart") and "part" or "model")
	local newKind = wantAcc and "acc" or (#new == 1 and "part" or "model")
	local sameShape = old and #oldList == #new and oldKind == newKind
	if sameShape then
		for i, n in ipairs(new) do
			local target = oldList[i]
			local ok = pcall(function() target:ApplyMesh(n.part) end)
			if ok then
				pcall(function() target.CollisionFidelity = n.part.CollisionFidelity end)
				n.part:Destroy()
			else
				-- no ApplyMesh: the new MeshPart takes the old one's place
				n.part.Name = target.Name
				n.part:SetAttribute("VFPiece", target:GetAttribute("VFPiece"))
				moveExtras(target, n.part)
				n.part.Parent = target.Parent
				if target == old then old = n.part end
				target:Destroy()
				target = n.part
			end
			local oldSa = target:FindFirstChildOfClass("SurfaceAppearance")
			if oldSa then oldSa:Destroy() end
			if n.sa then n.sa.Parent = target end
		end
		e.kept = old
	else
		local holder
		if wantAcc then
			holder = Instance.new("Accessory")
			new[1].part.Name = "Handle"
			new[1].part.Parent = holder
		elseif #new > 1 then
			holder = Instance.new("Model")
			for i, n in ipairs(new) do
				n.part.Name = o.name .. "_" .. i
				n.part:SetAttribute("VFPiece", i)
				n.part.Parent = holder
			end
		else
			holder = new[1].part
		end
		for _, n in ipairs(new) do if n.sa then n.sa.Parent = n.part end end
		local parent = (old and old.Parent) or (e.preview and e.preview.Parent) or folder()
		if old then moveExtras(old, holder) old:Destroy() end
		holder.Parent = parent
		e.kept = holder
	end
	e.kept.Name = o.name
	e.kept:SetAttribute("VFId", o.id)
	e.kept:SetAttribute("VFKept", e.sig)
	if wantAcc then log(o.name .. " is an Accessory (" .. o.accessory.type .. ", " .. o.accessory.attachment .. "): select it and open Avatar → Accessory Fitting Tool to check the fit and upload it.") end
	e.keptSig = e.sig
	told["edited:" .. o.id] = nil
	dropPreview(e)
	placeKept(e, o)
	setHidden(e.kept, false)
	return true
end

local function keep()
	if keeping then return end
	if not running then warnOnce("turn on Live Link first: Keep uploads what the link shows") return end
	-- which objects: the selection (any part of a linked object), else every mesh changed since its last Keep
	local ids, order = {}, {}
	for _, s in ipairs(Selection:Get()) do
		local x = s
		while x and x ~= game do
			local id = x:GetAttribute("VFId")
			if id then
				if not ids[id] then ids[id] = true table.insert(order, id) end
				break
			end
			x = x.Parent
		end
	end
	local picked = #order > 0
	if not picked then
		for id, e in pairs(entries) do
			if e.kind == "mesh" and e.last and e.keptSig ~= e.sig then table.insert(order, id) end
		end
	end
	local todo = {}
	for _, id in ipairs(order) do
		local e = entries[id]
		if e and e.kind == "mesh" and e.last then
			if e.keptSig ~= e.sig then table.insert(todo, e) end
		end
	end
	if #todo == 0 then
		log(picked and "nothing to keep: the selected meshes are already kept (Roblox parts are always saved)" or "nothing to keep: every linked mesh is already kept")
		return
	end
	keeping = true
	keepButton:SetActive(true)
	local recording = ChangeHistoryService:TryBeginRecording("Vertex Forge Keep")
	local done, failed = 0, 0
	for _, e in ipairs(todo) do
		log("keeping " .. e.last.name .. " (uploading)…")
		local ok, res, err = pcall(keepOne, e)
		if ok and res then
			done += 1
		else
			failed += 1
			local msg = tostring(ok and err or res)
			if string.find(msg, "Allow Local Plugins To Create Assets", 1, true) then
				warnOnce("Keep needs a Studio setting: File → Studio Settings → search \"Allow Local Plugins To Create Assets\" → turn it on, then click Keep again. (The place itself does not need to be published.)")
				failed = #todo - done
				break
			end
			warnOnce("could not keep " .. e.last.name .. ": " .. msg)
		end
	end
	if recording then ChangeHistoryService:FinishRecording(recording, Enum.FinishRecordingOperation.Commit) end
	keepButton:SetActive(false)
	keeping = false
	log("kept " .. done .. " object(s)" .. (failed > 0 and (", " .. failed .. " failed") or "") .. ". Save the place to keep them.")
end

-- ------------------------------------------------------------------ loop
local function loop()
	local failures = 0
	local announced = false
	scanPlace()
	while running do
		if missing() then rev = "" end -- something was deleted here: rebuild it
		local d, err = get("/vf/state?rev=" .. HttpService:UrlEncode(rev))
		if not d then
			failures += 1
			if failures == 1 or failures % 40 == 0 then warnOnce("not connected: " .. err .. hint(err)) end
		elseif not keeping then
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
		log("live link off (kept meshes and Roblox parts stay; live previews are not saved)")
	end
end)

keepButton.Click:Connect(function()
	keepButton:SetActive(false)
	task.spawn(keep)
end)

flipButton.Click:Connect(function()
	flip = not flip
	plugin:SetSetting("VFFlip", flip)
	flipButton:SetActive(flip)
	rev = "" -- rebuild the live meshes (kept ones change at the next Keep)
	for _, e in pairs(entries) do
		if e.kind == "mesh" then dropPreview(e) end
	end
	log(flip and "meshes flipped" or "meshes not flipped")
end)
flipButton:SetActive(flip)
