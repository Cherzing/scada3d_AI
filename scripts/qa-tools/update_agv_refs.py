from pathlib import Path

# functional scripts/tests
p = Path("scripts/final-renders.mjs")
s = p.read_text(encoding="utf-8").replace("'129'", "'G1000'").replace("'131'", "'A0701'")
p.write_text(s, encoding="utf-8")

p = Path("scripts/e2e-ui.mjs")
s = p.read_text(encoding="utf-8").replace("code: '131'", "code: 'A0701'")
p.write_text(s, encoding="utf-8")

p = Path("server/tests/demo.test.ts")
s = p.read_text(encoding="utf-8")
s = s.replace("AL312 / '129'", "AL312 / G1000").replace("code, '129'", "code, 'G1000'")
p.write_text(s, encoding="utf-8")

p = Path("server/tests/config-adapters.test.ts")
s = p.read_text(encoding="utf-8")
s = s.replace("i.code === '129'", "i.code === 'G1000'")
s = s.replace("'code', '129'", "'code', 'G1000'")
s = s.replace("event.code, '129'", "event.code, 'G1000'")
s = s.replace("validated.valid[0]!.code, '129'", "validated.valid[0]!.code, 'G1000'")
p.write_text(s, encoding="utf-8")

# WCS bridge examples (mapping only)
for f in ["scripts/wcs-bridge-map.test.mjs", "scripts/wcs-rmq-bridge.mjs"]:
    p = Path(f)
    s = p.read_text(encoding="utf-8").replace("'129'", "'G1000'").replace(":129:", ":G1000:")
    p.write_text(s, encoding="utf-8")

# docs
p = Path("docs/CONFIG_GUIDE.md")
s = p.read_text(encoding="utf-8").replace("code: '129'", "code: 'G1000'")
p.write_text(s, encoding="utf-8")

p = Path("docs/ALARM_ARCHITECTURE.md")
s = p.read_text(encoding="utf-8").replace("agv-estop`→AL312/129", "agv-estop`→AL312/G1000")
p.write_text(s, encoding="utf-8")

p = Path("docs/GATEWAY_S7.md")
s = p.read_text(encoding="utf-8")
s = s.replace("{ code: '129', label: 急停触发, severity: critical, advice: '…', s7Value: 129 }",
              "{ code: 'G1000', label: 急停触发, severity: critical, advice: '…', s7Value: 129 }")
s = s.replace("PLC 写 `129` → 事件 `code: \"129\"` → 服务端按 agv profile 富化为「急停触发」",
              "PLC 写 `129` → 事件 `code: \"G1000\"`（或原样 `129` 后由 profile s7Value 映射）→ 服务端按 agv profile 富化为「急停触发」")
p.write_text(s, encoding="utf-8")

p = Path("README.md")
s = p.read_text(encoding="utf-8")
s = s.replace("`agvStat` 129–132 的中文口径来自现有资料。",
              "现场 AGV 告警键已改为 Excel 的 `Axxxx / Cxxxx / Gxxxx` 等 312 条真实码（旧数字码 129–132 已不再使用）。")
p.write_text(s, encoding="utf-8")
print("agv refs updated")
