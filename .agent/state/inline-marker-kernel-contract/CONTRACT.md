# Task Contract

## 0. Meta

```yaml
schema_version: 1
contract_id: 20261129-123057-contract
task_id: 3ff74b14
approved_by: pending
```

## 1. 4W

```yaml
what_changes:
  files:
    - docs/superpowers/specs/2026-11-29-inline-marker-kernel-contract.md
    - docs/superpowers/plans/2026-11-29-inline-marker-kernel-contract.md
  rationale:
    - 块级标记已移出文本流（#55），行内标记是最后一块内核债
    - #53 复审暴露的 B1/B2/M2/M3 都源于行内标记在文本流中
how_to_verify:
  tests: []
  manual_steps: []
feedback_signals:
  success_metrics: [ADR 与计划经维护者确认]
  failure_metrics: [未批准即改 web/]
done_when:
  - 设计稿 + 集成计划确认
```

## 2. Phase Alignment

```yaml
phase: v0.13.x 编辑器内核
in_roadmap: yes
adr_required: yes
adr_ref: docs/superpowers/specs/2026-11-29-inline-marker-kernel-contract.md
```

## 3. Risk

```yaml
risk_score: high
blast_radius: web/model.js renderInline + web/app.js 光标/序列化全链路
reversible: partial
```

## 4. Approvals

```yaml
approvals:
  - role: maintainer
    status: pending
    note: 设计阶段不动代码
```
