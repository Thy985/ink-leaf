# 全文搜索代码样例

下面是 export 片段（sql）：

```sql
SELECT id, title FROM docs WHERE tag = 'note' ORDER BY updated_at DESC;
```

缩进式代码块（四个空格）：

    cp draft.md final.md
    --dry-run

另一段围栏代码：

```bash
node --check web/model.js
--save
```