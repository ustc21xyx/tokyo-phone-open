package org.tokyophone.model

import kotlin.test.*
import org.json.JSONObject

class OfflinePhaseTest {
    private val active = OfflineSession.fromJson(JSONObject("""{"id":"scene","status":"active"}"""))

    @Test
    fun oldResponsesRemainEditableUntilEitherDeviceStartsAJob() {
        assertTrue(active.phase().canEdit)
        assertTrue(active.phase().canSettle)
        assertTrue(active.phase().canDelete)
        for (phase in listOf(
            active.phase(localGeneration = true),
            active.phase(localSettlement = true),
            active.copy(generating = true).phase(),
            active.copy(settling = true).phase(),
        )) {
            assertFalse(phase.canEdit)
            assertFalse(phase.canSettle)
            assertFalse(phase.canDelete)
        }
    }

    @Test
    fun aCheckpointCanBeFinalizedButNeverEditedAndAnArchiveIsReadOnly() {
        val interrupted = OfflineSession.fromJson(
            JSONObject("""{"id":"scene","status":"active","awaiting_settlement":true,"settling":false}"""),
        )
        assertEquals(OfflinePhase.AWAITING_SETTLEMENT, interrupted.phase())
        assertTrue(interrupted.phase().canSettle)
        assertTrue(interrupted.phase().canDelete)
        assertFalse(interrupted.phase().canEdit)
        assertFalse(interrupted.phase(localSettlement = true).canSettle)
        val archived = interrupted.copy(status = "settled").phase()
        assertFalse(archived.canSettle)
        assertFalse(archived.canEdit)
        assertTrue(archived.canDelete)
    }
}
