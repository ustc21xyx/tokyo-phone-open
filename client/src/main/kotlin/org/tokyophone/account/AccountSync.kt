package org.tokyophone.account

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import org.tokyophone.platform.ClientPlatform

data class SyncConflict(val key: SyncKey, val local: String?, val cloud: String?)

class AccountSync(
    private val platform: ClientPlatform,
    private val client: AccountClient,
    private val applyValue: (SyncKey, String?) -> Unit,
) {
    private data class Pending(val value: String?, val revision: Long)
    private data class Item(val key: SyncKey, val cloud: SyncRecord?, val pending: Pending?, val conflict: Boolean = false)

    private val lock = Any()
    private val requests = Mutex()
    private val entries = readEntries()
    private val _conflicts = MutableStateFlow(currentConflicts())
    val conflicts = _conflicts.asStateFlow()

    fun edit(key: SyncKey, value: String?) {
        synchronized(lock) {
            val item = entries[key] ?: Item(key, null, null)
            val previous = item.pending
            if (previous != null && previous.value == value) return
            if (previous == null && item.cloud?.value == value) return
            entries[key] = if (item.cloud?.value == value && item.cloud != null) {
                item.copy(pending = null, conflict = false)
            } else {
                item.copy(pending = Pending(value, previous?.revision ?: item.cloud?.revision ?: 0))
            }
            persist()
        }
    }

    fun restoreLocal() {
        synchronized(lock) {
            for ((key, item) in entries) applyValue(key, if (item.pending != null) item.pending.value else item.cloud?.value)
        }
    }

    suspend fun synchronize() = requests.withLock {
        val remote = client.syncRecords()
        synchronized(lock) {
            val newest = remote.filter { it.revision > (entries[it.key]?.cloud?.revision ?: 0) }
            for (record in newest) receive(record)
            if (newest.isNotEmpty()) persist()
        }
        val pending = synchronized(lock) {
            entries.values.filterNot { it.conflict }.mapNotNull { item ->
                item.pending?.let { item.key to it }
            }
        }
        for ((key, sent) in pending) {
            val reply = client.syncRecord(key, sent.value, sent.revision)
            synchronized(lock) {
                val item = entries.getValue(key)
                val cloud = reply.record
                if (reply.conflict) {
                    entries[key] = item.copy(cloud = cloud, conflict = true)
                } else if (item.pending == sent) {
                    entries[key] = item.copy(cloud = cloud, pending = null, conflict = false)
                } else {
                    entries[key] = item.copy(
                        cloud = cloud,
                        pending = item.pending?.copy(revision = cloud?.revision ?: 0),
                        conflict = false,
                    )
                }
                persist()
            }
        }
    }

    fun resolve(key: SyncKey, keepLocal: Boolean) {
        synchronized(lock) {
            val item = entries[key]?.takeIf { it.conflict } ?: return
            val pending = if (keepLocal) item.pending?.copy(revision = item.cloud?.revision ?: 0) else null
            entries[key] = item.copy(pending = pending, conflict = false)
            if (!keepLocal) applyValue(key, item.cloud?.value)
            persist()
        }
    }

    fun importLegacy(legacy: ClientPlatform): Int {
        synchronized(lock) {
            var imported = 0
            fun accept(key: SyncKey, value: String) {
                if (key in entries || value.isBlank()) return
                entries[key] = Item(key, null, Pending(value, 0))
                applyValue(key, value)
                imported++
            }
            for ((scope, setting) in listOf("line_draft" to "line_drafts_json", "offline_draft" to "offline_drafts_json")) {
                val drafts = runCatching { JSONObject(legacy.getPreference(setting).orEmpty()) }.getOrDefault(JSONObject())
                for (id in drafts.keys()) accept(SyncKey(scope, id), drafts.optString(id, ""))
            }
            legacy.getPreference("last_offline_session_id")?.let {
                accept(SyncKey("resume", "offline_session"), it)
            }
            persist()
            return imported
        }
    }

    private fun receive(record: SyncRecord) {
        val item = entries[record.key] ?: Item(record.key, null, null)
        if (record.revision <= (item.cloud?.revision ?: 0)) return
        val pending = item.pending
        if (pending == null || record.value == pending.value) {
            entries[record.key] = item.copy(cloud = record, pending = null, conflict = false)
            applyValue(record.key, record.value)
        } else {
            entries[record.key] = item.copy(cloud = record, conflict = record.revision > pending.revision)
        }
    }

    private fun currentConflicts() = entries.values.filter { it.conflict }.map {
        SyncConflict(it.key, it.pending?.value, it.cloud?.value)
    }

    private fun persist() {
        val array = JSONArray()
        for ((key, item) in entries) {
            val row = JSONObject().put("scope", key.scope).put("key", key.key).put("conflict", item.conflict)
            row.put("cloud", item.cloud?.let { JSONObject().put("value", it.value ?: JSONObject.NULL).put("revision", it.revision) })
            row.put("pending", item.pending?.let { JSONObject().put("value", it.value ?: JSONObject.NULL).put("revision", it.revision) })
            array.put(row)
        }
        platform.updatePreferences("account_sync_v1" to array.toString())
        _conflicts.value = currentConflicts()
    }

    private fun readEntries(): MutableMap<SyncKey, Item> {
        val raw = platform.getPreference("account_sync_v1") ?: return mutableMapOf()
        return runCatching {
            val array = JSONArray(raw)
            val values = mutableMapOf<SyncKey, Item>()
            for (i in 0 until array.length()) {
                val row = array.getJSONObject(i)
                val key = SyncKey(row.getString("scope"), row.getString("key"))
                fun value(obj: JSONObject) = if (obj.isNull("value")) null else obj.getString("value")
                val cloud = row.optJSONObject("cloud")?.let { SyncRecord(key, value(it), it.getLong("revision")) }
                val pending = row.optJSONObject("pending")?.let { Pending(value(it), it.getLong("revision")) }
                values[key] = Item(key, cloud, pending, row.optBoolean("conflict"))
            }
            values
        }.getOrDefault(mutableMapOf())
    }
}
