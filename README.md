# Instance Diff Viewer

A client-side tool for comparing ServiceNow instance data at the field level. Export records from two instances, drag them into the viewer, and see exactly what's different — down to individual field values, outgoing references, incoming records, junction members, and nested relationships at any depth.

## Quick Start

1. **Export data** from each ServiceNow instance using one of the background scripts in `src/`
2. **Open** `src/ui-page/instance-diff.html` in a browser (or deploy as a ServiceNow UI Page)
3. **Drag & drop** (or upload) the two JSON files — one as Source, one as Target
4. **Click Compare** to see the diff

## How It Works

- Records are matched across instances by **business key** (e.g., `name` for script includes, `user_name` for users) — not sys_id
- All comparison logic runs **client-side** in the browser — no server needed
- Fields are compared using both raw `value` and `display_value`
- Supports **outgoing** references, **incoming** records, **junction/M:N** relationships, and **recursive nested relations** at any depth

## File Structure

```
src/
├── ui-page/
│   ├── instance-diff.html              # Standalone viewer — open in any browser
│   └── instance-diff-sn.xml            # ServiceNow UI Page XML wrapper (same viewer)
├── background-scripts/
│   └── export-instance-data.js         # Recursive export script with nested relations
├── export-scripts/
│   ├── export-data.js                  # Flat export script (outgoing, incoming, junctions)
│   └── relationship-discovery.js       # Discover table relationships
└── styles/
    └── instance-diff.css               # CSS reference (embedded in HTML)
samples/
├── source-sys_user_group.json          # Sample source export
└── target-sys_user_group.json          # Sample target export
```

## Export Scripts

There are two export scripts depending on your needs:

### Option A: Recursive Export (`background-scripts/export-instance-data.js`)

The full-featured script. Supports nested relations to any depth — each outgoing, incoming, or junction entry can have its own sub-relations.

**Usage:**
1. Open **Scripts - Background** in your ServiceNow instance
2. Paste the script and configure `CONFIG`
3. Run and copy the JSON output
4. Repeat on the second instance with the same config
5. Save each output as a `.json` file

**CONFIG reference:**

```javascript
var CONFIG = {
    base_table: 'sys_script_include',      // Table to export
    query: 'sys_scope=global^active=true', // Encoded query filter
    identifiedBy: 'name',                  // Business key field (string or [field1, field2])
    displayedBy: 'name',                   // Display label field
    maxRecords: 5000,                      // Safety cap per query
    ignoreFields: ['sys_created_on', 'sys_created_by', 'sys_updated_on', 'sys_updated_by'],
    relations: {
        to: [/* outgoing */],
        from: [/* incoming */],
        junctions: [/* M:N */]
    }
};
```

**Outgoing (`to`)** — reference fields on the base table pointing to other records:
```javascript
to: [
    { fromTable: 'sys_ui_policy', via: 'sys_scope', toTable: 'sys_scope' }
]
```

**Incoming (`from`)** — records in other tables pointing back to the base table:
```javascript
from: [
    {
        fromTable: 'sys_ui_policy_action',
        via: 'ui_policy',
        toTable: 'sys_ui_policy',
        identifiedBy: 'sys_id',
        query: 'active=true'
    }
]
```

**Junctions** — many-to-many relationships through a junction table:
```javascript
junctions: [
    {
        junctionTable: 'sys_user_grmember',
        via: 'group',
        relatedTable: 'sys_user',
        relatedField: 'user',
        query: ''
    }
]
```

**Nested relations** — any relation entry can include a `relations` object to go deeper:
```javascript
from: [
    {
        fromTable: 'sys_ui_policy_action',
        via: 'ui_policy',
        toTable: 'sys_ui_policy',
        relations: {
            to: [
                { fromTable: 'sys_ui_policy_action', via: 'sys_scope', toTable: 'sys_scope' }
            ],
            from: [],
            junctions: []
        }
    }
]
```

Maximum recursion depth is 5 levels.

### Option B: Flat Export (`export-scripts/export-data.js`)

Simpler script without recursion. Exports base records with one level of outgoing refs, incoming refs, and junctions. Good for straightforward comparisons.

### Relationship Discovery (`export-scripts/relationship-discovery.js`)

Run this first to discover what relationships exist for any table:

```javascript
var TABLE_NAME = 'sys_user_group'; // Change this
```

Outputs JSON listing all outgoing reference fields, incoming references from other tables, and junction/M:N table candidates.

## Viewer Features

### Comparison Tabs

Each record shows tabs for different comparison dimensions:

- **Fields** — Side-by-side field comparison with value and display_value
- **Outgoing** — Referenced records (e.g., manager, parent group)
- **Incoming** — Records in other tables pointing to this record
- **Junctions** — M:N related records through junction tables

### Record Status Colors

| Color  | Status       | Meaning                          |
|--------|--------------|----------------------------------|
| Green  | Match        | Record exists in both, all same  |
| Yellow | Different    | Record exists in both, has diffs |
| Red    | Source Only  | Record only in source instance   |
| Blue   | Target Only  | Record only in target instance   |

### Navigation

- **Left sidebar** lists all records with status badges
- **Filter chips** at the top filter by status (Match / Diff / Source Only / Target Only)
- **Search** by business key name
- Click any record to see detailed comparison in the right panel
- Expandable rows show nested relation diffs inline

### Additional Features

- **Drag & drop** JSON files directly onto the viewer
- **Settings** panel for configuring diff behavior
- **Export** comparison results
- **Keyboard navigation** through records

## JSON Format

The viewer expects JSON in this format:

```json
{
    "export_meta": {
        "instance_name": "dev01",
        "base_table": "sys_script_include",
        "query": "active=true",
        "exportedAt": "2024-01-15 10:30:00",
        "totalRecords": 150
    },
    "schema": {
        "fields": {
            "field_name": { "type": "reference", "reference_table": "sys_scope" }
        }
    },
    "data": {
        "base_records": [
            {
                "business_key": "MyScriptInclude",
                "fields": {
                    "name": { "value": "MyScriptInclude", "display_value": "MyScriptInclude" },
                    "active": { "value": "true", "display_value": "true" }
                },
                "outgoing": {},
                "incoming": {},
                "junctions": {}
            }
        ]
    }
}
```

## Deploying to ServiceNow

1. Create a new **UI Page** named `instance-diff`
2. Paste the contents of `instance-diff-sn.xml` into the XML field
3. Access at `https://your-instance.service-now.com/instance-diff.do`

The UI Page version is identical to the standalone HTML — same CSS, same JavaScript, same features.
