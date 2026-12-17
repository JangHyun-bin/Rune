function Div(block)
  for _, class in ipairs(block.classes) do
    if class == "rune-break-before" then
      local page = pandoc.RawBlock("openxml", '<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
      return {page, block}
    end
  end
end
