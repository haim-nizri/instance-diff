/**
 * Relationship Discovery Script for ServiceNow
 * Run this as a Background Script to discover all relationships for a given table.
 * Output: JSON describing outgoing refs, incoming refs, and junction tables.
 *
 * Usage:
 *   1. Paste into Scripts - Background
 *   2. Set TABLE_NAME below
 *   3. Run and copy the JSON output
 */

var TABLE_NAME = 'sys_user_group'; // <-- Change this

(function discoverRelationships(tableName) {
    var result = {
        table: tableName,
        discovered_at: new GlideDateTime().getDisplayValue(),
        instance: gs.getProperty('instance_name'),
        outgoing_refs: {},
        incoming_refs: {},
        junctions: {}
    };

    // --- 1. Outgoing references (fields on this table that point to other tables) ---
    var dictGR = new GlideRecord('sys_dictionary');
    dictGR.addQuery('name', tableName);
    dictGR.addQuery('internal_type', 'reference');
    dictGR.addQuery('active', true);
    dictGR.query();

    while (dictGR.next()) {
        var fieldName = dictGR.element.toString();
        var refTable = dictGR.reference.toString();
        if (!fieldName || !refTable) continue;

        // Find the display field for the referenced table
        var displayField = _getDisplayField(refTable);

        result.outgoing_refs[fieldName] = {
            table: refTable,
            display_field: displayField,
            label: dictGR.column_label.toString() || fieldName
        };
    }

    // --- 2. Incoming references (fields on OTHER tables that point to this table) ---
    var inGR = new GlideRecord('sys_dictionary');
    inGR.addQuery('internal_type', 'reference');
    inGR.addQuery('reference', tableName);
    inGR.addQuery('active', true);
    inGR.query();

    while (inGR.next()) {
        var srcTable = inGR.name.toString();
        var srcField = inGR.element.toString();
        if (!srcTable || !srcField) continue;

        // Skip self-references from junction discovery (handled separately)
        var key = srcTable + '.' + srcField;
        var displayField = _getDisplayField(srcTable);

        result.incoming_refs[key] = {
            table: srcTable,
            field: srcField,
            display_field: displayField,
            label: inGR.column_label.toString() || srcField
        };
    }

    // --- 3. Junction/M:N tables ---
    // Look for tables that have exactly 2 reference fields, one pointing to our table
    var junctionCandidates = {};

    var jGR = new GlideRecord('sys_dictionary');
    jGR.addQuery('internal_type', 'reference');
    jGR.addQuery('reference', tableName);
    jGR.addQuery('active', true);
    jGR.query();

    while (jGR.next()) {
        var jTable = jGR.name.toString();
        var jField = jGR.element.toString();
        if (!jTable || !jField) continue;
        if (!junctionCandidates[jTable]) {
            junctionCandidates[jTable] = { from_field: jField };
        }
    }

    // For each candidate, find the other reference field(s)
    for (var candTable in junctionCandidates) {
        var refFields = [];
        var dGR = new GlideRecord('sys_dictionary');
        dGR.addQuery('name', candTable);
        dGR.addQuery('internal_type', 'reference');
        dGR.addQuery('active', true);
        dGR.query();

        while (dGR.next()) {
            refFields.push({
                field: dGR.element.toString(),
                reference: dGR.reference.toString()
            });
        }

        // A junction table typically has exactly 2 reference fields
        if (refFields.length === 2) {
            var fromField = junctionCandidates[candTable].from_field;
            var toField, toTable;

            for (var i = 0; i < refFields.length; i++) {
                if (refFields[i].field !== fromField) {
                    toField = refFields[i].field;
                    toTable = refFields[i].reference;
                }
            }

            if (toField && toTable) {
                var toDisplay = _getDisplayField(toTable);
                result.junctions[candTable] = {
                    junction_table: candTable,
                    from_field: fromField,
                    to_field: toField,
                    to_table: toTable,
                    to_display_field: toDisplay
                };
            }
        }
    }

    // --- Output ---
    var output = JSON.stringify(result, null, 2);
    gs.info('=== RELATIONSHIP DISCOVERY OUTPUT ===');
    gs.info(output);
    gs.info('=== END OUTPUT ===');
    gs.print(output);

    function _getDisplayField(table) {
        var descGR = new GlideRecord('sys_dictionary');
        descGR.addQuery('name', table);
        descGR.addQuery('display', true);
        descGR.setLimit(1);
        descGR.query();
        if (descGR.next()) {
            return descGR.element.toString();
        }
        return 'name'; // fallback
    }

})(TABLE_NAME);
