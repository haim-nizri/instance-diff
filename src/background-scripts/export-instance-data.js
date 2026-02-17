/*  Instance Data Exporter — Background Script
    Run in: Scripts - Background
    Outputs JSON in the exact format the Instance Diff Viewer expects.
    Supports recursive nested relations to any depth.

    Run on two instances with same config → save output as .json →
    drag both files into the viewer to compare.
*/

var CONFIG = {
    base_table: 'sys_script_include',
    query: 'sys_scope=global^active=true',
    identifiedBy: 'name',       // field(s) used as business_key — string or [field1, field2]
    displayedBy: 'name',        // field used as display label
    maxRecords: 5000,
    ignoreFields: ['sys_created_on', 'sys_created_by', 'sys_updated_on', 'sys_updated_by'],
    relations: {
        to: [
            // Outgoing refs: records this table points TO (shown in "Outgoing" tab)
            // Each entry = one reference field on the base table
            // { fromTable: 'sys_ui_policy', via: 'sys_scope', toTable: 'sys_scope' }
            // { fromTable: 'sys_ui_policy', via: 'table', toTable: 'sys_db_object',
            //   query: '',            // optional extra filter on the referenced table
            //   relations: {          // optional: go deeper on the referenced record
            //       to: [], from: [], junctions: []
            //   }
            // }
        ],
        from: [
            // Incoming refs: records in OTHER tables pointing back here (shown in "Incoming" tab)
            // { fromTable: 'sys_ui_policy_action', via: 'ui_policy', toTable: 'sys_ui_policy',
            //   identifiedBy: 'sys_id', query: '',
            //   relations: {          // optional: go deeper on each child record
            //       to: [{ fromTable: 'sys_ui_policy_action', via: 'sys_scope', toTable: 'sys_scope' }],
            //       from: [], junctions: []
            //   }
            // }
        ],
        junctions: [
            // Many-to-many through a junction/m2m table (shown in "Junctions" tab)
            // { junctionTable: 'sys_user_grmember', via: 'group',
            //   relatedTable: 'sys_user', relatedField: 'user', query: '',
            //   relations: {          // optional: go deeper on each related record
            //       to: [], from: [], junctions: []
            //   }
            // }
        ]
    }
};

(function(config) {
    var CHUNK_SIZE = 3000;
    var MAX_DEPTH = 5;

    function chunk(arr, size) {
        var out = [];
        for (var i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
        return out;
    }

    function inQuery(ids, field) {
        return ids.length > 0 ? field + 'IN' + ids.join(',') : '0=1';
    }

    function indent(depth) {
        var s = '';
        for (var i = 0; i < depth; i++) s += '  ';
        return s;
    }

    // Extract all fields as { value, display_value } objects
    function extractFields(gr, excludeSysId) {
        var fields = {};
        for (var prop in gr) {
            try {
                if (config.ignoreFields.indexOf(prop) !== -1) continue;
                if (excludeSysId && prop === 'sys_id') continue;

                var val = gr.getValue(prop);
                if (val !== null) {
                    val = val.replace(/(\r\n|\r)/g, '\n');
                    var dv = gr.getDisplayValue(prop) || '';
                    if (dv) dv = (dv + '').replace(/(\r\n|\r)/g, '\n');
                    fields[prop] = { value: val, display_value: dv };
                }
            } catch (e) { /* skip non-column props */ }
        }
        return fields;
    }

    // Build business_key from a GlideRecord
    function buildKey(gr, identifiedBy) {
        identifiedBy = identifiedBy || config.identifiedBy || 'sys_id';
        if (Array.isArray(identifiedBy) && identifiedBy.length === 2) {
            return gr.getValue(identifiedBy[0]) + '|' + gr.getValue(identifiedBy[1]);
        }
        var uid = gr.getValue(identifiedBy);
        if (!uid) uid = gr.getValue('sys_id');
        return uid;
    }

    // ================================================================
    //  Generic recursive relation processor
    //  Works on any array of records (base, incoming, outgoing, etc.)
    // ================================================================
    function processRelations(records, indexBySysId, tableName, relConfig, depth) {
        if (!relConfig || depth > MAX_DEPTH) return;

        var sysIds = [];
        for (var id in indexBySysId) sysIds.push(id);
        if (sysIds.length === 0) return;

        // ---- Outgoing "to" relations ----
        var toRels = relConfig.to || [];
        for (var ri = 0; ri < toRels.length; ri++) {
            var rel = toRels[ri];

            // Collect reference values from records' fields
            var collector = { ids: [], map: {} };
            for (var si = 0; si < sysIds.length; si++) {
                var sid = sysIds[si];
                var idx = indexBySysId[sid];
                var fieldData = records[idx].fields[rel.via];
                if (fieldData && fieldData.value) {
                    var val = fieldData.value;
                    if (collector.ids.indexOf(val) === -1) collector.ids.push(val);
                    if (!collector.map[val]) collector.map[val] = [];
                    collector.map[val].push(sid);
                }
            }
            if (collector.ids.length === 0) continue;

            gs.print(indent(depth) + 'Outgoing: ' + tableName + '.' + rel.via +
                     ' → ' + rel.toTable + ' (' + collector.ids.length + ' refs)');

            chunk(collector.ids, CHUNK_SIZE).forEach(function(c) {
                var idField = (rel.toTable === 'sys_choice') ? 'value' : 'sys_id';
                var q = inQuery(c, idField);
                if (rel.query) q = rel.query + '^' + q;

                var gr = new GlideRecord(rel.toTable);
                gr.addEncodedQuery(q);
                gr.setLimit(config.maxRecords);
                gr.query();

                while (gr.next()) {
                    var lookupKey = (idField === 'sys_id') ? gr.getUniqueValue() : gr.getValue(idField);
                    var outRec = {
                        business_key: gr.getDisplayValue() || gr.getUniqueValue(),
                        display_value: gr.getDisplayValue() || '',
                        table: rel.toTable,
                        fields: extractFields(gr, false)
                    };

                    // Recursively process nested relations on this outgoing record
                    if (rel.relations) {
                        outRec.outgoing = {};
                        outRec.incoming = {};
                        outRec.junctions = {};
                        var tempIndex = {};
                        tempIndex[gr.getUniqueValue()] = 0;
                        processRelations([outRec], tempIndex, rel.toTable, rel.relations, depth + 1);
                    }

                    var parents = collector.map[lookupKey] || [];
                    for (var p = 0; p < parents.length; p++) {
                        var pIdx = indexBySysId[parents[p]];
                        if (pIdx !== undefined) {
                            records[pIdx].outgoing[rel.via] = outRec;
                        }
                    }
                }
            });
        }

        // ---- Incoming "from" relations ----
        var fromRels = relConfig.from || [];
        for (var fi = 0; fi < fromRels.length; fi++) {
            var frel = fromRels[fi];
            var relationLabel = frel.fromTable + '.' + frel.via;

            gs.print(indent(depth) + 'Incoming: ' + relationLabel + ' (' + sysIds.length + ' parents)');

            var childRecords = [];
            var childIndexBySysId = {};

            chunk(sysIds, CHUNK_SIZE).forEach(function(c) {
                var q = inQuery(c, frel.via);
                if (frel.query) q = frel.query + '^' + q;

                var gr = new GlideRecord(frel.fromTable);
                gr.addEncodedQuery(q);
                gr.setLimit(config.maxRecords);
                gr.query();

                while (gr.next()) {
                    var parentSysId = gr.getValue(frel.via);
                    var childRec = {
                        business_key: buildKey(gr, frel.identifiedBy || 'sys_id'),
                        display_value: gr.getDisplayValue() || '',
                        fields: extractFields(gr, false)
                    };

                    if (frel.relations) {
                        childRec.outgoing = {};
                        childRec.incoming = {};
                        childRec.junctions = {};
                    }

                    var pIdx = indexBySysId[parentSysId];
                    if (pIdx !== undefined) {
                        if (!records[pIdx].incoming[relationLabel]) records[pIdx].incoming[relationLabel] = [];
                        records[pIdx].incoming[relationLabel].push(childRec);

                        if (frel.relations) {
                            var childSysId = gr.getUniqueValue();
                            if (childIndexBySysId[childSysId] === undefined) {
                                childIndexBySysId[childSysId] = childRecords.length;
                                childRecords.push(childRec);
                            }
                        }
                    }
                }
            });

            // Recursively process nested relations on child records
            if (frel.relations && childRecords.length > 0) {
                processRelations(childRecords, childIndexBySysId, frel.fromTable, frel.relations, depth + 1);
            }
        }

        // ---- Junction relations ----
        var juncRels = relConfig.junctions || [];
        for (var ji = 0; ji < juncRels.length; ji++) {
            var jrel = juncRels[ji];

            gs.print(indent(depth) + 'Junction: ' + jrel.junctionTable +
                     ' (' + jrel.via + ' → ' + jrel.relatedField + ' → ' + jrel.relatedTable + ')');

            // Step A: Query junction table for pairs
            var junctionPairs = [];
            var relatedIds = [];

            chunk(sysIds, CHUNK_SIZE).forEach(function(c) {
                var q = inQuery(c, jrel.via);
                if (jrel.query) q = jrel.query + '^' + q;

                var grJ = new GlideRecord(jrel.junctionTable);
                grJ.addEncodedQuery(q);
                grJ.setLimit(config.maxRecords);
                grJ.query();

                while (grJ.next()) {
                    var parentSysId = grJ.getValue(jrel.via);
                    var relatedSysId = grJ.getValue(jrel.relatedField);
                    if (parentSysId && relatedSysId) {
                        junctionPairs.push({ parentSysId: parentSysId, relatedSysId: relatedSysId });
                        if (relatedIds.indexOf(relatedSysId) === -1) relatedIds.push(relatedSysId);
                    }
                }
            });

            // Step B: Query related table
            var relatedRecords = {};
            var relatedList = [];
            var relatedIndex = {};

            if (relatedIds.length > 0) {
                chunk(relatedIds, CHUNK_SIZE).forEach(function(c) {
                    var grR = new GlideRecord(jrel.relatedTable);
                    grR.addEncodedQuery(inQuery(c, 'sys_id'));
                    grR.setLimit(config.maxRecords);
                    grR.query();

                    while (grR.next()) {
                        var rSysId = grR.getUniqueValue();
                        var relRec = {
                            business_key: grR.getDisplayValue() || rSysId,
                            display_value: grR.getDisplayValue() || '',
                            fields: extractFields(grR, false)
                        };

                        if (jrel.relations) {
                            relRec.outgoing = {};
                            relRec.incoming = {};
                            relRec.junctions = {};
                        }

                        relatedRecords[rSysId] = relRec;

                        if (jrel.relations) {
                            relatedIndex[rSysId] = relatedList.length;
                            relatedList.push(relRec);
                        }
                    }
                });
            }

            // Recursively process nested relations on related records
            if (jrel.relations && relatedList.length > 0) {
                processRelations(relatedList, relatedIndex, jrel.relatedTable, jrel.relations, depth + 1);
            }

            // Step C: Link pairs to base records
            for (var pi = 0; pi < junctionPairs.length; pi++) {
                var pair = junctionPairs[pi];
                var pIdx = indexBySysId[pair.parentSysId];
                if (pIdx === undefined) continue;

                if (!records[pIdx].junctions[jrel.junctionTable]) {
                    records[pIdx].junctions[jrel.junctionTable] = [];
                }

                var related = relatedRecords[pair.relatedSysId] || {
                    business_key: pair.relatedSysId,
                    display_value: pair.relatedSysId,
                    fields: {}
                };

                records[pIdx].junctions[jrel.junctionTable].push({
                    related_record: related
                });
            }

            gs.print(indent(depth) + '  ' + junctionPairs.length + ' pairs, ' +
                     relatedIds.length + ' unique related');
        }
    }

    // ================================================================
    //  Main execution
    // ================================================================

    // Step 1: Query base records
    var baseRecords = [];
    var baseIndexBySysId = {};
    var excludeSysId = config.identifiedBy !== 'sys_id';

    var gr = new GlideRecord(config.base_table);
    if (config.query) gr.addEncodedQuery(config.query);
    gr.setLimit(config.maxRecords);
    gr.orderBy(config.identifiedBy || 'sys_id');
    gr.query();

    while (gr.next()) {
        var sysId = gr.getUniqueValue();
        var rec = {
            business_key: buildKey(gr),
            fields: extractFields(gr, excludeSysId),
            outgoing: {},
            incoming: {},
            junctions: {}
        };
        baseIndexBySysId[sysId] = baseRecords.length;
        baseRecords.push(rec);
    }

    gs.print('Exported ' + baseRecords.length + ' base records from ' + config.base_table);

    // Step 2: Recursively process all relations
    processRelations(baseRecords, baseIndexBySysId, config.base_table, config.relations, 0);

    // Step 3: Build schema (detect reference fields)
    var schemaFields = {};
    try {
        var td = new GlideTableDescriptor(config.base_table);
        var edList = td.getElementDescriptors();
        for (var i = 0; i < edList.size(); i++) {
            var ed = edList.get(i);
            var internalType = ed.getInternalType() + '';
            if (internalType === 'reference' || internalType === 'glide_list') {
                schemaFields[ed.getName() + ''] = {
                    type: 'reference',
                    reference_table: ed.getReference() + ''
                };
            }
        }
    } catch (e) { /* GlideTableDescriptor may not be available */ }

    // Output
    gs.print(JSON.stringify({
        export_meta: {
            instance_name: gs.getProperty('instance_name', 'unknown'),
            base_table: config.base_table,
            query: config.query,
            exportedAt: new GlideDateTime().getDisplayValue(),
            totalRecords: baseRecords.length
        },
        schema: Object.keys(schemaFields).length > 0 ? { fields: schemaFields } : null,
        data: {
            base_records: baseRecords
        }
    }, null, 2));

})(CONFIG);
