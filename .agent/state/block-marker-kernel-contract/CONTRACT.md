# Task Contract

> 由 `/onboard` 同步生成；Risk 上调至 medium/high（见 §3）。

## 0. Meta

```yaml
schema_version: 1
contract_id: 20261129-075903-contract
task_id: 3ff74b14
approved_by: pending
```

## 1. 4W（What / How / Feedback / Done）

```yaml
what_changes:
  files:
    - docs/superpowers/specs/2026-11-29-block-marker-kernel-contract.md   # 新增 ADR
    - docs/superpowers/plans/2026-11-29-block-marker-kernel-contract.md   # 新增集成计划
    - .agent/state/block-marker-kernel-contract/STATE.md                  # 记录 flow 升级
  rationale:
    - 用户决定采用 PR #54「块级标记移出文本流」为长期方向
    - 但实测证明 #54 只覆盖块级标记，行内标记仍留在文本流，且复现/继承了 #53 的边界缺陷
    - 在动手改代码前，必须先固化编辑器内核契约，否则会在错误基线上叠加补丁
how_to_verify:
  tests: []
  manual_steps: []
feedback_signals:
  success_metrics:
    - ADR 与计划经用户确认
  failure_metrics:
    - 跳过设计直接改代码 → 违反本次任务
done_when:
  - 设计文档 + 集成计划被用户确认
  - STATE.md 记录 flow 升级理由
```

## 2. Phase Alignment

```yaml
phase: v0.13.x 修补 / 编辑器内核
in_roadmap: yes
adr_required: yes
adr_ref: docs/superpowers/specs/2026-11-29-block-marker-kernel-contract.md
```

## 3. Risk

```yaml
risk_score: high
blast_radius: web/app.js（2430 行，编辑器内核：point/locate/storeDOM/restore/domPoint）
reversible: partial
```

## 4. Approvals

```yaml
approvals:
  - role: maintainer
    status: pending
    note: 设计文档与计划需确认后再动代码
```
