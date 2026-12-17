-- HTML readers differ in their support for role="doc-noteref". Resolve Rune's
-- generated references only after collecting all note bodies in a first pass.
local notes = {}
local starts = {}

local function collect(block)
  if block.classes:includes("rune-note") then
    notes[block.identifier] = block.content
    return {}
  end
  if FORMAT:match("^epub") and block.classes:includes("project-document") then
    local first = block.content[1]
    if first and first.t == "Header" then
      starts["#" .. block.identifier] = "#" .. first.identifier
    end
  end
end

local function link(item)
  if item.classes:includes("rune-noteref") then
    local body = assert(notes[item.target:sub(2)], "Missing Rune note " .. item.target)
    return pandoc.Note(body)
  end
  if starts[item.target] then
    item.target = starts[item.target]
    return item
  end
end

local function chapter(block)
  if FORMAT == "docx" and block.classes:includes("rune-break-before") then
    local page = pandoc.RawBlock("openxml", '<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
    return {page, block}
  end
  if not FORMAT:match("^epub") then return end
  if block.classes:includes("project-references") then return block.content end
  if not block.classes:includes("project-document") then return end

  -- EPUB navigation on Pandoc 3.1 needs top-level headings. Preserve the
  -- chapter language on headings and on each run of body blocks.
  local result, body = {}, {}
  local id = block.identifier
  local function flush()
    if #body == 0 then return end
    table.insert(result, pandoc.Div(body, pandoc.Attr(id, {}, block.attributes)))
    body = {}
    id = ""
  end
  for _, child in ipairs(block.content) do
    if child.t == "Header" then
      flush()
      if block.attributes.lang then child.attributes.lang = block.attributes.lang end
      table.insert(result, child)
      id = ""
    else
      table.insert(body, child)
    end
  end
  flush()
  return result
end

return {{Div = collect}, {Link = link, Div = chapter}}
