package org.tokyophone.model

import kotlin.test.*
import org.json.JSONObject
import org.tokyophone.ui.screens.v45Description

class AppSettingsTest {
    private val settings = AppSettings.fromJson(
        JSONObject(
            """{
                "nai_model": "v5",
                "nai_style_prefix": "stale legacy field",
                "nai_v5_style_prefix": "watercolor",
                "nai_v5_negative_prompt": "noise",
                "nai_v45_style_prefix": "",
                "nai_v45_negative_prompt": "border",
                "default_nai_v45_style_prefix": "ink",
                "default_nai_v45_negative_prompt": "blur",
                "user_profile": {"name": "A", "ward": "B", "bio": "C"}
            }""",
        ),
    )

    @Test
    fun switchesWithoutOverwritingOtherModelOrRestoringAnIntentionalClear() {
        assertEquals("watercolor", settings.activePrompts.style)
        val alt = settings.copy(naiModel = DrawingModel.V45)
        assertEquals(DrawingPrompts("", "border"), alt.activePrompts)
        val change = alt.changesSince(settings, accountMode = true)
        assertEquals(1, change.length())
        assertEquals("v4.5", change.getString("nai_model"))
        assertEquals(0, alt.changesSince(settings, accountMode = false).length())
        assertEquals(settings, alt.copy(naiModel = DrawingModel.V5))
    }

    @Test
    fun independentEditsAndExplicitClearsSurviveRoundTrip() {
        val v5 = settings.withActivePrompts(settings.activePrompts.copy(style = ""))
        val alt = v5.copy(naiModel = DrawingModel.V45)
        val edited = alt.withActivePrompts(alt.activePrompts.copy(negative = ""))
        val restored = edited.copy(naiModel = DrawingModel.V5)
        val patch = restored.changesSince(settings, accountMode = true)
        assertEquals(2, patch.length())
        assertEquals("", patch.getString("nai_v5_style_prefix"))
        assertEquals("", patch.getString("nai_v45_negative_prompt"))
        assertFalse(patch.has("nai_style_prefix"))
        assertEquals("noise", restored.activePrompts.negative)
    }

    @Test
    fun restoringDefaultsUsesServerTextOnlyForTheSelectedModel() {
        val alt = settings.copy(naiModel = DrawingModel.V45)
        val reset = alt.withActivePrompts(alt.defaults.getValue(alt.naiModel))
        val patch = reset.changesSince(alt, accountMode = true)
        assertEquals(2, patch.length())
        assertEquals("ink", patch.getString("nai_v45_style_prefix"))
        assertEquals("blur", patch.getString("nai_v45_negative_prompt"))
        assertEquals(settings.activePrompts, reset.copy(naiModel = DrawingModel.V5).activePrompts)
    }

    @Test
    fun legacyFieldsOnlyBelongToActiveModelAndRenderingUsesServerParameters() {
        val legacy = AppSettings.fromJson(
            JSONObject("""{"nai_model":"v4.5","nai_style_prefix":"pencil","nai_v45_steps":33,"nai_v45_scale":6.7}"""),
        )
        assertEquals("pencil", legacy.activePrompts.style)
        assertEquals("", legacy.copy(naiModel = DrawingModel.V5).activePrompts.style)
        assertEquals("V4.5 Full · 33 步 · CFG 6.7", legacy.drawingParameters.v45Description())
        assertEquals("V4.5 Full", settings.drawingParameters.v45Description())
        assertTrue(legacy.defaults.isEmpty())
    }

    @Test
    fun unrelatedChangesDoNotMaterializeDefaultsAndIdentityPatchesAreWholeObjects() {
        val temperature = settings.copy(llmTemperature = 0.6).changesSince(settings, accountMode = true)
        assertEquals(1, temperature.length())
        assertEquals(0.6, temperature.getDouble("llm_temperature"))
        val profile = settings.copy(userBio = "").changesSince(settings, accountMode = true)
        assertEquals(1, profile.length())
        assertEquals("A", profile.getJSONObject("user_profile").getString("name"))
        assertEquals("B", profile.getJSONObject("user_profile").getString("ward"))
        assertEquals("", profile.getJSONObject("user_profile").getString("bio"))
    }
}
