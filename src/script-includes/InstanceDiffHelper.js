/**
 * InstanceDiffHelper — Script Include (Client-callable, Global scope)
 *
 * Deploy: ServiceNow > System Definition > Script Includes
 *   Name:            InstanceDiffHelper
 *   Client callable: true
 *   Accessible from: All application scopes
 *
 * Provides GlideAjax methods for the Live Compare feature of Instance Diff Viewer.
 */
var InstanceDiffHelper = Class.create();
InstanceDiffHelper.prototype = Object.extendsObject(AbstractAjaxProcessor, {

    CHUNK_SIZE: 3000,
    MAX_RECORDS_DEFAULT: 500,

    // ================================================================
    //  1. searchTables — autocomplete for table picker
    // ================================================================
    searchTables: function() {
        var query = this.getParameter('sysparm_query') || '';
        if (!query || query.length < 2) return this._json([]);

        var tables = [];
        var gr = new GlideRecord('sys_db_object');
        gr.addEncodedQuery('nameSTARTSWITH' + query + '^ORlabelLIKE' + query);
        gr.addQuery('sys_update_name', '!=', '');
        gr.orderBy('name');
        gr.setLimit(20);
        gr.query();

        while (gr.next()) {
            tables.push({
                name: gr.getValue('name'),
                label: gr.getValue('label') || gr.getValue('name')
            });
        }
        return this._json(tables);
    },

    // ================================================================
    //  2. getTableFields — populate business key dropdown
    // ================================================================
    getTableFields: function() {
        var table = this.getParameter('sysparm_table') || '';
        if (!table) return this._json([]);

        var fields = [];
        var gr = new GlideRecord('sys_dictionary');
        gr.addQuery('name', table);
        gr.addQuery('element', '!=', '');
        gr.addQuery('active', true);
        gr.orderBy('element');
        gr.query();

        while (gr.next()) {
            fields.push({
                element: gr.getValue('element'),
                label: gr.getValue('column_label') || gr.getValue('element'),
                type: gr.getValue('internal_type'),
                reference: gr.getValue('reference') || ''
            });
        }
        return this._json(fields);
    },

    // ================================================================
    //  3. discoverRelationships — port of relationship-discovery.js
    // ================================================================
    discoverRelationships: function() {
        var tableName = this.getParameter('sysparm_table') || '';
        if (!tableName) return this._json({ error: 'No table specified' });

        var result = {
            table: tableName,
            outgoing_refs: {},
            incoming_refs: {},
            junctions: {}
        };

        // Outgoing references (fields on this table pointing to other tables)
        var dictGR = new GlideRecord('sys_dictionary');
        dictGR.addQuery('name', tableName);
        dictGR.addQuery('internal_type', 'reference');
        dictGR.addQuery('active', true);
        dictGR.query();

        while (dictGR.next()) {
            var fieldName = dictGR.getValue('element');
            var refTable = dictGR.getValue('reference');
            if (!fieldName || !refTable) continue;

            result.outgoing_refs[fieldName] = {
                table: refTable,
                display_field: this._getDisplayField(refTable),
                label: dictGR.getValue('column_label') || fieldName
            };
        }

        // Incoming references (fields on OTHER tables pointing to this table)
        var inGR = new GlideRecord('sys_dictionary');
        inGR.addQuery('internal_type', 'reference');
        inGR.addQuery('reference', tableName);
        inGR.addQuery('active', true);
        inGR.query();

        while (inGR.next()) {
            var srcTable = inGR.getValue('name');
            var srcField = inGR.getValue('element');
            if (!srcTable || !srcField) continue;

            var key = srcTable + '.' + srcField;
            result.incoming_refs[key] = {
                table: srcTable,
                field: srcField,
                display_field: this._getDisplayField(srcTable),
                label: inGR.getValue('column_label') || srcField
            };
        }

        // Junction / M:N tables
        var junctionCandidates = {};
        var jGR = new GlideRecord('sys_dictionary');
        jGR.addQuery('internal_type', 'reference');
        jGR.addQuery('reference', tableName);
        jGR.addQuery('active', true);
        jGR.query();

        while (jGR.next()) {
            var jTable = jGR.getValue('name');
            var jField = jGR.getValue('element');
            if (!jTable || !jField) continue;
            if (!junctionCandidates[jTable]) {
                junctionCandidates[jTable] = { from_field: jField };
            }
        }

        for (var candTable in junctionCandidates) {
            var refFields = [];
            var dGR = new GlideRecord('sys_dictionary');
            dGR.addQuery('name', candTable);
            dGR.addQuery('internal_type', 'reference');
            dGR.addQuery('active', true);
            dGR.query();

            while (dGR.next()) {
                refFields.push({
                    field: dGR.getValue('element'),
                    reference: dGR.getValue('reference')
                });
            }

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
                    result.junctions[candTable] = {
                        junction_table: candTable,
                        from_field: fromField,
                        to_field: toField,
                        to_table: toTable,
                        to_display_field: this._getDisplayField(toTable)
                    };
                }
            }
        }

        return this._json(result);
    },

    // ================================================================
    //  4. exportLocalData — batched GlideRecord export (local instance)
    // ================================================================
    exportLocalData: function() {
        var configStr = this.getParameter('sysparm_config') || '';
        if (!configStr) return this._json({ error: 'No config provided' });

        var config;
        try { config = JSON.parse(configStr); }
        catch (e) { return this._json({ error: 'Invalid config JSON' }); }

        return this._json(this._exportViaGlideRecord(config));
    },

    // ================================================================
    //  5. exportRemoteData — proxy via RESTMessageV2 to target instance
    // ================================================================
    exportRemoteData: function() {
        var configStr = this.getParameter('sysparm_config') || '';
        if (!configStr) return this._json({ error: 'No config provided' });

        var config;
        try { config = JSON.parse(configStr); }
        catch (e) { return this._json({ error: 'Invalid config JSON' }); }

        var targetUrl = (config.target_url || '').replace(/\/+$/, '');
        var targetUser = config.target_user || '';
        var targetPass = config.target_pass || '';

        if (!targetUrl || !targetUser || !targetPass) {
            return this._json({ error: 'Missing target credentials (url, user, pass)' });
        }

        try {
            return this._json(this._exportViaREST(config, targetUrl, targetUser, targetPass));
        } catch (e) {
            return this._json({ error: 'Remote export failed: ' + e.message });
        }
    },

    // ================================================================
    //  PRIVATE: Export via GlideRecord (local instance)
    // ================================================================
    _exportViaGlideRecord: function(config) {
        var self = this;
        var table = config.base_table;
        var query = config.query || '';
        var identifiedBy = config.identifiedBy || 'name';
        var maxRecords = Math.min(config.maxRecords || self.MAX_RECORDS_DEFAULT, 5000);
        var ignoreFields = config.ignoreFields || ['sys_created_on', 'sys_created_by', 'sys_updated_on', 'sys_updated_by'];
        var relations = config.relations || { to: [], from: [], junctions: [] };

        var baseRecords = [];
        var baseIndexBySysId = {};
        var excludeSysId = identifiedBy !== 'sys_id';

        var gr = new GlideRecord(table);
        if (query) gr.addEncodedQuery(query);
        gr.setLimit(maxRecords);
        gr.orderBy(identifiedBy);
        gr.query();

        while (gr.next()) {
            var sysId = gr.getUniqueValue();
            var rec = {
                business_key: self._buildKey(gr, identifiedBy),
                fields: self._extractFields(gr, excludeSysId, ignoreFields),
                outgoing: {},
                incoming: {},
                junctions: {}
            };
            baseIndexBySysId[sysId] = baseRecords.length;
            baseRecords.push(rec);
        }

        // Process relations (1 level only in live mode)
        self._processRelationsLocal(baseRecords, baseIndexBySysId, table, relations, 0, 1, ignoreFields, maxRecords);

        // Build schema
        var schemaFields = {};
        try {
            var td = new GlideTableDescriptor(table);
            var edList = td.getElementDescriptors();
            for (var i = 0; i < edList.size(); i++) {
                var ed = edList.get(i);
                var intType = ed.getInternalType() + '';
                if (intType === 'reference' || intType === 'glide_list') {
                    schemaFields[ed.getName() + ''] = {
                        type: 'reference',
                        reference_table: ed.getReference() + ''
                    };
                }
            }
        } catch (e) { /* skip */ }

        return {
            export_meta: {
                instance_name: gs.getProperty('instance_name', 'unknown'),
                base_table: table,
                query: query,
                exportedAt: new GlideDateTime().getDisplayValue(),
                totalRecords: baseRecords.length
            },
            schema: Object.keys(schemaFields).length > 0 ? { fields: schemaFields } : null,
            data: { base_records: baseRecords }
        };
    },

    // ================================================================
    //  PRIVATE: Export via REST (remote target instance)
    // ================================================================
    _exportViaREST: function(config, targetUrl, targetUser, targetPass) {
        var self = this;
        var table = config.base_table;
        var query = config.query || '';
        var identifiedBy = config.identifiedBy || 'name';
        var maxRecords = Math.min(config.maxRecords || self.MAX_RECORDS_DEFAULT, 5000);
        var ignoreFields = config.ignoreFields || ['sys_created_on', 'sys_created_by', 'sys_updated_on', 'sys_updated_by'];
        var relations = config.relations || { to: [], from: [], junctions: [] };

        // Fetch base records
        var baseRecords = [];
        var baseIndexBySysId = {};
        var excludeSysId = identifiedBy !== 'sys_id';

        var baseResult = self._restTableQuery(targetUrl, targetUser, targetPass, table, query, maxRecords);
        if (baseResult.error) return { error: baseResult.error };

        var rows = baseResult.result || [];
        for (var i = 0; i < rows.length; i++) {
            var row = rows[i];
            var sysId = self._restVal(row.sys_id);
            var rec = {
                business_key: self._restBuildKey(row, identifiedBy),
                fields: self._restExtractFields(row, excludeSysId, ignoreFields),
                outgoing: {},
                incoming: {},
                junctions: {}
            };
            baseIndexBySysId[sysId] = baseRecords.length;
            baseRecords.push(rec);
        }

        // Process relations via REST (1 level)
        self._processRelationsREST(baseRecords, baseIndexBySysId, table, relations, 0, 1,
            targetUrl, targetUser, targetPass, ignoreFields, maxRecords);

        // Build schema from remote sys_dictionary
        var schemaFields = {};
        var schemaDicts = self._restTableQuery(targetUrl, targetUser, targetPass, 'sys_dictionary',
            'name=' + table + '^internal_typeINreference,glide_list^active=true', 500);
        if (schemaDicts.result) {
            for (var si = 0; si < schemaDicts.result.length; si++) {
                var sd = schemaDicts.result[si];
                var elem = self._restVal(sd.element);
                if (elem) {
                    schemaFields[elem] = {
                        type: 'reference',
                        reference_table: self._restVal(sd.reference) || ''
                    };
                }
            }
        }

        // Derive instance name from URL
        var instanceName = targetUrl.replace(/^https?:\/\//, '').replace(/\.service-now\.com.*/, '').replace(/\..*/, '');

        return {
            export_meta: {
                instance_name: instanceName || 'target',
                base_table: table,
                query: query,
                exportedAt: new GlideDateTime().getDisplayValue(),
                totalRecords: baseRecords.length
            },
            schema: Object.keys(schemaFields).length > 0 ? { fields: schemaFields } : null,
            data: { base_records: baseRecords }
        };
    },

    // ================================================================
    //  PRIVATE: Relation processors (Local GlideRecord)
    // ================================================================
    _processRelationsLocal: function(records, indexBySysId, tableName, relConfig, depth, maxDepth, ignoreFields, maxRecords) {
        var self = this;
        if (!relConfig || depth >= maxDepth) return;

        var sysIds = [];
        for (var id in indexBySysId) sysIds.push(id);
        if (sysIds.length === 0) return;

        // Outgoing
        var toRels = relConfig.to || [];
        for (var ri = 0; ri < toRels.length; ri++) {
            var rel = toRels[ri];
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

            var chunks = self._chunk(collector.ids, self.CHUNK_SIZE);
            for (var ci = 0; ci < chunks.length; ci++) {
                var c = chunks[ci];
                var idField = 'sys_id';
                var q = self._inQuery(c, idField);

                var gr = new GlideRecord(rel.toTable);
                gr.addEncodedQuery(q);
                gr.setLimit(maxRecords);
                gr.query();

                while (gr.next()) {
                    var lookupKey = gr.getUniqueValue();
                    var outRec = {
                        business_key: gr.getDisplayValue() || gr.getUniqueValue(),
                        display_value: gr.getDisplayValue() || '',
                        table: rel.toTable,
                        fields: self._extractFields(gr, false, ignoreFields)
                    };

                    var parents = collector.map[lookupKey] || [];
                    for (var p = 0; p < parents.length; p++) {
                        var pIdx = indexBySysId[parents[p]];
                        if (pIdx !== undefined) {
                            records[pIdx].outgoing[rel.via] = outRec;
                        }
                    }
                }
            }
        }

        // Incoming
        var fromRels = relConfig.from || [];
        for (var fi = 0; fi < fromRels.length; fi++) {
            var frel = fromRels[fi];
            var relationLabel = frel.fromTable + '.' + frel.via;

            var fChunks = self._chunk(sysIds, self.CHUNK_SIZE);
            for (var fci = 0; fci < fChunks.length; fci++) {
                var fc = fChunks[fci];
                var fq = self._inQuery(fc, frel.via);
                if (frel.query) fq = frel.query + '^' + fq;

                var fgr = new GlideRecord(frel.fromTable);
                fgr.addEncodedQuery(fq);
                fgr.setLimit(maxRecords);
                fgr.query();

                while (fgr.next()) {
                    var parentSysId = fgr.getValue(frel.via);
                    var childRec = {
                        business_key: self._buildKey(fgr, frel.identifiedBy || 'sys_id'),
                        display_value: fgr.getDisplayValue() || '',
                        fields: self._extractFields(fgr, false, ignoreFields)
                    };

                    var pIdx = indexBySysId[parentSysId];
                    if (pIdx !== undefined) {
                        if (!records[pIdx].incoming[relationLabel]) records[pIdx].incoming[relationLabel] = [];
                        records[pIdx].incoming[relationLabel].push(childRec);
                    }
                }
            }
        }

        // Junctions
        var juncRels = relConfig.junctions || [];
        for (var ji = 0; ji < juncRels.length; ji++) {
            var jrel = juncRels[ji];
            var junctionPairs = [];
            var relatedIds = [];

            var jChunks = self._chunk(sysIds, self.CHUNK_SIZE);
            for (var jci = 0; jci < jChunks.length; jci++) {
                var jc = jChunks[jci];
                var jq = self._inQuery(jc, jrel.via);
                if (jrel.query) jq = jrel.query + '^' + jq;

                var grJ = new GlideRecord(jrel.junctionTable);
                grJ.addEncodedQuery(jq);
                grJ.setLimit(maxRecords);
                grJ.query();

                while (grJ.next()) {
                    var jpSysId = grJ.getValue(jrel.via);
                    var relatedSysId = grJ.getValue(jrel.relatedField);
                    if (jpSysId && relatedSysId) {
                        junctionPairs.push({ parentSysId: jpSysId, relatedSysId: relatedSysId });
                        if (relatedIds.indexOf(relatedSysId) === -1) relatedIds.push(relatedSysId);
                    }
                }
            }

            var relatedRecords = {};
            if (relatedIds.length > 0) {
                var rChunks = self._chunk(relatedIds, self.CHUNK_SIZE);
                for (var rci = 0; rci < rChunks.length; rci++) {
                    var grR = new GlideRecord(jrel.relatedTable);
                    grR.addEncodedQuery(self._inQuery(rChunks[rci], 'sys_id'));
                    grR.setLimit(maxRecords);
                    grR.query();

                    while (grR.next()) {
                        var rSysId = grR.getUniqueValue();
                        relatedRecords[rSysId] = {
                            business_key: grR.getDisplayValue() || rSysId,
                            display_value: grR.getDisplayValue() || '',
                            fields: self._extractFields(grR, false, ignoreFields)
                        };
                    }
                }
            }

            for (var pi = 0; pi < junctionPairs.length; pi++) {
                var pair = junctionPairs[pi];
                var ppIdx = indexBySysId[pair.parentSysId];
                if (ppIdx === undefined) continue;

                if (!records[ppIdx].junctions[jrel.junctionTable]) {
                    records[ppIdx].junctions[jrel.junctionTable] = [];
                }

                var related = relatedRecords[pair.relatedSysId] || {
                    business_key: pair.relatedSysId,
                    display_value: pair.relatedSysId,
                    fields: {}
                };

                records[ppIdx].junctions[jrel.junctionTable].push({
                    related_record: related
                });
            }
        }
    },

    // ================================================================
    //  PRIVATE: Relation processors (Remote REST)
    // ================================================================
    _processRelationsREST: function(records, indexBySysId, tableName, relConfig, depth, maxDepth,
                                     targetUrl, targetUser, targetPass, ignoreFields, maxRecords) {
        var self = this;
        if (!relConfig || depth >= maxDepth) return;

        var sysIds = [];
        for (var id in indexBySysId) sysIds.push(id);
        if (sysIds.length === 0) return;

        // Outgoing
        var toRels = relConfig.to || [];
        for (var ri = 0; ri < toRels.length; ri++) {
            var rel = toRels[ri];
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

            var chunks = self._chunk(collector.ids, self.CHUNK_SIZE);
            for (var ci = 0; ci < chunks.length; ci++) {
                var q = 'sys_idIN' + chunks[ci].join(',');
                var result = self._restTableQuery(targetUrl, targetUser, targetPass, rel.toTable, q, maxRecords);
                var rows = result.result || [];

                for (var row_i = 0; row_i < rows.length; row_i++) {
                    var row = rows[row_i];
                    var lookupKey = self._restVal(row.sys_id);
                    var outRec = {
                        business_key: self._restDisplay(row) || lookupKey,
                        display_value: self._restDisplay(row) || '',
                        table: rel.toTable,
                        fields: self._restExtractFields(row, false, ignoreFields)
                    };

                    var parents = collector.map[lookupKey] || [];
                    for (var p = 0; p < parents.length; p++) {
                        var pIdx = indexBySysId[parents[p]];
                        if (pIdx !== undefined) {
                            records[pIdx].outgoing[rel.via] = outRec;
                        }
                    }
                }
            }
        }

        // Incoming
        var fromRels = relConfig.from || [];
        for (var fi = 0; fi < fromRels.length; fi++) {
            var frel = fromRels[fi];
            var relationLabel = frel.fromTable + '.' + frel.via;

            var fChunks = self._chunk(sysIds, self.CHUNK_SIZE);
            for (var fci = 0; fci < fChunks.length; fci++) {
                var fq = frel.via + 'IN' + fChunks[fci].join(',');
                if (frel.query) fq = frel.query + '^' + fq;

                var fResult = self._restTableQuery(targetUrl, targetUser, targetPass, frel.fromTable, fq, maxRecords);
                var fRows = fResult.result || [];

                for (var fri = 0; fri < fRows.length; fri++) {
                    var fRow = fRows[fri];
                    var parentSysId = self._restVal(fRow[frel.via]);
                    var childRec = {
                        business_key: self._restBuildKey(fRow, frel.identifiedBy || 'sys_id'),
                        display_value: self._restDisplay(fRow) || '',
                        fields: self._restExtractFields(fRow, false, ignoreFields)
                    };

                    var fpIdx = indexBySysId[parentSysId];
                    if (fpIdx !== undefined) {
                        if (!records[fpIdx].incoming[relationLabel]) records[fpIdx].incoming[relationLabel] = [];
                        records[fpIdx].incoming[relationLabel].push(childRec);
                    }
                }
            }
        }

        // Junctions
        var juncRels = relConfig.junctions || [];
        for (var ji = 0; ji < juncRels.length; ji++) {
            var jrel = juncRels[ji];
            var junctionPairs = [];
            var relatedIds = [];

            var jChunks = self._chunk(sysIds, self.CHUNK_SIZE);
            for (var jci = 0; jci < jChunks.length; jci++) {
                var jq = jrel.via + 'IN' + jChunks[jci].join(',');
                if (jrel.query) jq = jrel.query + '^' + jq;

                var jResult = self._restTableQuery(targetUrl, targetUser, targetPass, jrel.junctionTable, jq, maxRecords);
                var jRows = jResult.result || [];

                for (var jri = 0; jri < jRows.length; jri++) {
                    var jRow = jRows[jri];
                    var jpSysId = self._restVal(jRow[jrel.via]);
                    var relatedSysId = self._restVal(jRow[jrel.relatedField]);
                    if (jpSysId && relatedSysId) {
                        junctionPairs.push({ parentSysId: jpSysId, relatedSysId: relatedSysId });
                        if (relatedIds.indexOf(relatedSysId) === -1) relatedIds.push(relatedSysId);
                    }
                }
            }

            var relatedRecords = {};
            if (relatedIds.length > 0) {
                var rChunks = self._chunk(relatedIds, self.CHUNK_SIZE);
                for (var rci = 0; rci < rChunks.length; rci++) {
                    var rq = 'sys_idIN' + rChunks[rci].join(',');
                    var rResult = self._restTableQuery(targetUrl, targetUser, targetPass, jrel.relatedTable, rq, maxRecords);
                    var rRows = rResult.result || [];

                    for (var rri = 0; rri < rRows.length; rri++) {
                        var rRow = rRows[rri];
                        var rSysId = self._restVal(rRow.sys_id);
                        relatedRecords[rSysId] = {
                            business_key: self._restDisplay(rRow) || rSysId,
                            display_value: self._restDisplay(rRow) || '',
                            fields: self._restExtractFields(rRow, false, ignoreFields)
                        };
                    }
                }
            }

            for (var pi = 0; pi < junctionPairs.length; pi++) {
                var pair = junctionPairs[pi];
                var ppIdx = indexBySysId[pair.parentSysId];
                if (ppIdx === undefined) continue;

                if (!records[ppIdx].junctions[jrel.junctionTable]) {
                    records[ppIdx].junctions[jrel.junctionTable] = [];
                }

                var related = relatedRecords[pair.relatedSysId] || {
                    business_key: pair.relatedSysId,
                    display_value: pair.relatedSysId,
                    fields: {}
                };

                records[ppIdx].junctions[jrel.junctionTable].push({
                    related_record: related
                });
            }
        }
    },

    // ================================================================
    //  PRIVATE: REST helper — query target Table API
    // ================================================================
    _restTableQuery: function(targetUrl, user, pass, table, query, limit) {
        var url = targetUrl + '/api/now/table/' + table +
            '?sysparm_display_value=all' +
            '&sysparm_exclude_reference_link=true' +
            '&sysparm_limit=' + (limit || 500);
        if (query) url += '&sysparm_query=' + encodeURIComponent(query);

        var rm = new sn_ws.RESTMessageV2();
        rm.setEndpoint(url);
        rm.setHttpMethod('GET');
        rm.setBasicAuth(user, pass);
        rm.setRequestHeader('Accept', 'application/json');
        rm.setRequestHeader('Content-Type', 'application/json');

        var response = rm.execute();
        var httpStatus = response.getStatusCode();

        if (httpStatus == 401) {
            return { error: 'Authentication failed (401) — check target credentials' };
        }
        if (httpStatus == 403) {
            return { error: 'Access forbidden (403) — insufficient permissions on target' };
        }
        if (httpStatus < 200 || httpStatus >= 300) {
            return { error: 'HTTP ' + httpStatus + ' from target instance' };
        }

        var body = response.getBody();
        try {
            return JSON.parse(body);
        } catch (e) {
            return { error: 'Invalid JSON response from target', result: [] };
        }
    },

    // ================================================================
    //  PRIVATE: GlideRecord helpers
    // ================================================================
    _extractFields: function(gr, excludeSysId, ignoreFields) {
        var fields = {};
        for (var prop in gr) {
            try {
                if (ignoreFields && ignoreFields.indexOf(prop) !== -1) continue;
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
    },

    _buildKey: function(gr, identifiedBy) {
        identifiedBy = identifiedBy || 'name';
        if (Array.isArray(identifiedBy) && identifiedBy.length === 2) {
            return gr.getValue(identifiedBy[0]) + '|' + gr.getValue(identifiedBy[1]);
        }
        var uid = gr.getValue(identifiedBy);
        if (!uid) uid = gr.getValue('sys_id');
        return uid;
    },

    // ================================================================
    //  PRIVATE: REST field helpers
    // ================================================================
    _restVal: function(field) {
        if (!field) return '';
        if (typeof field === 'object') return field.value || '';
        return field + '';
    },

    _restDisplay: function(row) {
        // REST with sysparm_display_value=all: sys_name or use first display field
        if (row.sys_name) return this._restVal(row.sys_name);
        if (row.name) return typeof row.name === 'object' ? (row.name.display_value || row.name.value || '') : (row.name + '');
        return '';
    },

    _restBuildKey: function(row, identifiedBy) {
        identifiedBy = identifiedBy || 'name';
        if (Array.isArray(identifiedBy) && identifiedBy.length === 2) {
            return this._restVal(row[identifiedBy[0]]) + '|' + this._restVal(row[identifiedBy[1]]);
        }
        var val = this._restVal(row[identifiedBy]);
        if (!val) val = this._restVal(row.sys_id);
        return val;
    },

    _restExtractFields: function(row, excludeSysId, ignoreFields) {
        var fields = {};
        for (var prop in row) {
            if (ignoreFields && ignoreFields.indexOf(prop) !== -1) continue;
            if (excludeSysId && prop === 'sys_id') continue;
            if (prop === 'sys_tags') continue;

            var raw = row[prop];
            if (raw === null || raw === undefined) continue;

            if (typeof raw === 'object' && raw !== null) {
                // { value, display_value } format from sysparm_display_value=all
                fields[prop] = {
                    value: (raw.value !== undefined && raw.value !== null) ? (raw.value + '') : '',
                    display_value: (raw.display_value !== undefined && raw.display_value !== null) ? (raw.display_value + '') : ''
                };
            } else {
                fields[prop] = { value: raw + '', display_value: raw + '' };
            }
        }
        return fields;
    },

    // ================================================================
    //  PRIVATE: Utility helpers
    // ================================================================
    _chunk: function(arr, size) {
        var out = [];
        for (var i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
        return out;
    },

    _inQuery: function(ids, field) {
        return ids.length > 0 ? field + 'IN' + ids.join(',') : '0=1';
    },

    _getDisplayField: function(table) {
        var descGR = new GlideRecord('sys_dictionary');
        descGR.addQuery('name', table);
        descGR.addQuery('display', true);
        descGR.setLimit(1);
        descGR.query();
        if (descGR.next()) {
            return descGR.getValue('element');
        }
        return 'name';
    },

    _json: function(obj) {
        return JSON.stringify(obj);
    },

    type: 'InstanceDiffHelper'
});
