/**
 * Data Export Script for ServiceNow
 * Run as a Background Script to export base records + relationships as JSON.
 *
 * Usage:
 *   1. Run relationship-discovery.js first to identify relationships
 *   2. Configure the settings below
 *   3. Run and copy the JSON output
 *
 * Tips:
 *   - For large exports, increase the script timeout in System Properties
 *   - Use QUERY_FILTER to limit records (e.g., 'active=true')
 *   - Set MAX_RECORDS to cap output size during testing
 */

// ============================================================
// CONFIGURATION — Edit these values
// ============================================================

var CONFIG = {
    // Base table to export
    BASE_TABLE: 'sys_user_group',

    // Query filter (empty string = all records)
    QUERY_FILTER: 'active=true',

    // Field used to match records across instances (NOT sys_id)
    BUSINESS_KEY: 'name',

    // Maximum records to export (0 = no limit)
    MAX_RECORDS: 0,

    // Fields to export from the base table (empty array = all non-system fields)
    FIELDS: ['name', 'description', 'active', 'type', 'email', 'manager', 'parent', 'default_assignee'],

    // Whether to include system fields (sys_created_on, sys_updated_on, etc.)
    INCLUDE_SYSTEM_FIELDS: false,

    // Outgoing reference fields to resolve
    // Format: { field_name: { table, display_field } }
    OUTGOING_REFS: {
        'manager': { table: 'sys_user', display_field: 'name' },
        'parent': { table: 'sys_user_group', display_field: 'name' },
        'default_assignee': { table: 'sys_user', display_field: 'name' }
    },

    // Incoming references to collect
    // Format: { 'table.field': { table, field, display_field } }
    INCOMING_REFS: {
        'incident.assignment_group': { table: 'incident', field: 'assignment_group', display_field: 'number' },
        'change_request.assignment_group': { table: 'change_request', field: 'assignment_group', display_field: 'number' },
        'sys_user_group.parent': { table: 'sys_user_group', field: 'parent', display_field: 'name' }
    },

    // Junction/M:N relationships
    // Format: { junction_table: { from_field, to_field, to_table, to_display_field } }
    JUNCTIONS: {
        'sys_user_grmember': {
            junction_table: 'sys_user_grmember',
            from_field: 'group',
            to_field: 'user',
            to_table: 'sys_user',
            to_display_field: 'user_name'
        }
    },

    // Fields to export from related records (per table)
    // These fields will be included in outgoing, incoming, and junction related records
    // Format: { 'table_name': ['field1', 'field2', ...] }
    RELATED_FIELDS: {
        'sys_user': ['email', 'title', 'department', 'active', 'locked_out'],
        'incident': ['short_description', 'state', 'priority', 'category'],
        'change_request': ['short_description', 'state', 'type']
    }
};

// ============================================================
// EXPORT LOGIC — No edits needed below
// ============================================================

(function exportData(config) {
    var startTime = new GlideDateTime();

    var result = {
        export_meta: {
            instance_name: gs.getProperty('instance_name'),
            instance_url: gs.getProperty('glide.servlet.uri'),
            export_date: startTime.getValue(),
            base_table: config.BASE_TABLE,
            query_filter: config.QUERY_FILTER,
            business_key: config.BUSINESS_KEY,
            record_count: 0
        },
        schema: {
            base_table: config.BASE_TABLE,
            fields: {},
            outgoing_refs: config.OUTGOING_REFS,
            incoming_refs: config.INCOMING_REFS,
            junctions: config.JUNCTIONS
        },
        data: {
            base_records: []
        }
    };

    // Build field schema
    var dictGR = new GlideRecord('sys_dictionary');
    dictGR.addQuery('name', config.BASE_TABLE);
    dictGR.addNotNullQuery('element');
    dictGR.query();
    while (dictGR.next()) {
        var fn = dictGR.element.toString();
        if (config.FIELDS.length > 0 && config.FIELDS.indexOf(fn) === -1) continue;
        if (!config.INCLUDE_SYSTEM_FIELDS && fn.indexOf('sys_') === 0) continue;

        result.schema.fields[fn] = {
            type: dictGR.internal_type.toString(),
            max_length: parseInt(dictGR.max_length.toString(), 10) || 0
        };
        if (dictGR.internal_type.toString() === 'reference') {
            result.schema.fields[fn].reference_table = dictGR.reference.toString();
        }
    }

    // Query base records
    var gr = new GlideRecord(config.BASE_TABLE);
    if (config.QUERY_FILTER) {
        gr.addEncodedQuery(config.QUERY_FILTER);
    }
    if (config.MAX_RECORDS > 0) {
        gr.setLimit(config.MAX_RECORDS);
    }
    gr.query();

    var count = 0;
    while (gr.next()) {
        count++;
        var sysId = gr.getUniqueValue();
        var bizKey = gr.getValue(config.BUSINESS_KEY) || '';

        var record = {
            sys_id: sysId,
            business_key: bizKey,
            fields: {},
            outgoing: {},
            incoming: {},
            junctions: {}
        };

        // Export fields
        var fieldsToExport = config.FIELDS.length > 0 ? config.FIELDS : Object.keys(result.schema.fields);
        for (var f = 0; f < fieldsToExport.length; f++) {
            var fieldName = fieldsToExport[f];
            if (!config.INCLUDE_SYSTEM_FIELDS && fieldName.indexOf('sys_') === 0) continue;

            record.fields[fieldName] = {
                value: gr.getValue(fieldName) || '',
                display_value: gr.getDisplayValue(fieldName) || ''
            };
        }

        // Resolve outgoing references
        for (var refField in config.OUTGOING_REFS) {
            var refVal = gr.getValue(refField);
            if (!refVal) continue;

            var refConfig = config.OUTGOING_REFS[refField];
            var refGR = new GlideRecord(refConfig.table);
            if (refGR.get(refVal)) {
                var refBizKey = refGR.getValue(refConfig.display_field) || '';
                var outRef = {
                    sys_id: refVal,
                    display_value: gr.getDisplayValue(refField),
                    table: refConfig.table,
                    business_key: _deriveBusinessKey(refGR, refConfig.table)
                };
                var relFields = _exportRelatedFields(refGR, refConfig.table, config);
                if (relFields) outRef.fields = relFields;
                record.outgoing[refField] = outRef;
            }
        }

        // Collect incoming references
        for (var incKey in config.INCOMING_REFS) {
            var incConfig = config.INCOMING_REFS[incKey];
            record.incoming[incKey] = [];

            var incGR = new GlideRecord(incConfig.table);
            incGR.addQuery(incConfig.field, sysId);
            incGR.setLimit(500); // safety cap
            incGR.query();

            while (incGR.next()) {
                var incItem = {
                    sys_id: incGR.getUniqueValue(),
                    display_value: incGR.getDisplayValue(incConfig.display_field),
                    business_key: incGR.getDisplayValue(incConfig.display_field)
                };
                var incRelFields = _exportRelatedFields(incGR, incConfig.table, config);
                if (incRelFields) incItem.fields = incRelFields;
                record.incoming[incKey].push(incItem);
            }
        }

        // Collect junction/M:N records
        for (var juncTable in config.JUNCTIONS) {
            var juncConfig = config.JUNCTIONS[juncTable];
            record.junctions[juncTable] = [];

            var jGR = new GlideRecord(juncConfig.junction_table);
            jGR.addQuery(juncConfig.from_field, sysId);
            jGR.setLimit(1000); // safety cap
            jGR.query();

            while (jGR.next()) {
                var relatedId = jGR.getValue(juncConfig.to_field);
                var relatedGR = new GlideRecord(juncConfig.to_table);
                var relatedDisplay = '';
                var relatedBizKey = '';

                var juncRelFields = null;
                if (relatedId && relatedGR.get(relatedId)) {
                    relatedDisplay = relatedGR.getDisplayValue();
                    relatedBizKey = relatedGR.getValue(juncConfig.to_display_field) || relatedGR.getDisplayValue();
                    juncRelFields = _exportRelatedFields(relatedGR, juncConfig.to_table, config);
                }

                var relatedObj = {
                    sys_id: relatedId || '',
                    display_value: relatedDisplay,
                    business_key: relatedBizKey,
                    table: juncConfig.to_table
                };
                if (juncRelFields) relatedObj.fields = juncRelFields;

                record.junctions[juncTable].push({
                    junction_record: {
                        sys_id: jGR.getUniqueValue(),
                        display_value: jGR.getDisplayValue()
                    },
                    related_record: relatedObj
                });
            }
        }

        result.data.base_records.push(record);
    }

    result.export_meta.record_count = count;

    // Output
    var output = JSON.stringify(result, null, 2);
    gs.info('=== EXPORT DATA OUTPUT ===');
    gs.info(output);
    gs.info('=== END OUTPUT (exported ' + count + ' records) ===');
    gs.print(output);

    function _exportRelatedFields(glideRecord, table, cfg) {
        if (!cfg.RELATED_FIELDS || !cfg.RELATED_FIELDS[table]) return null;
        var fieldList = cfg.RELATED_FIELDS[table];
        var fields = {};
        for (var i = 0; i < fieldList.length; i++) {
            var fname = fieldList[i];
            fields[fname] = {
                value: glideRecord.getValue(fname) || '',
                display_value: glideRecord.getDisplayValue(fname) || ''
            };
        }
        return fields;
    }

    function _deriveBusinessKey(glideRecord, table) {
        // Try common business key fields
        var candidates = ['user_name', 'name', 'number', 'title', 'short_description'];
        for (var i = 0; i < candidates.length; i++) {
            var val = glideRecord.getValue(candidates[i]);
            if (val) return val;
        }
        return glideRecord.getDisplayValue();
    }

})(CONFIG);
