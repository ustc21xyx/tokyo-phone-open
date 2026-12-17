package org.tokyophone.model

import org.json.JSONObject

enum class DrawingModel(val id: String, val prefix: String) {
    V5("v5", "nai_v5"),
    V45("v4.5", "nai_v45"),
}

data class DrawingPrompts(val style: String = "", val negative: String = "")

data class DrawingParameters(
    val mediumSteps: Int? = null,
    val highSteps: Int? = null,
    val v45Steps: Int? = null,
    val v45Scale: Double? = null,
    val v45Rescale: Double? = null,
)

data class AppSettings(
    val llmModel: String = "",
    val proProfileModel: String = "",
    val worldAgentModel: String = "",
    val llmIdleTimeoutSec: Int = 60,
    val llmTemperature: Double = 0.85,
    val llmSystemExtra: String = "",
    val worldAwarenessEnabled: Boolean = true,
    val proactiveLineEnabled: Boolean = true,
    val naiModel: DrawingModel = DrawingModel.V5,
    val naiEffort: String = "medium",
    val naiUseStyle: Boolean = true,
    val drawingParameters: DrawingParameters = DrawingParameters(),
    val prompts: Map<DrawingModel, DrawingPrompts> = emptyMap(),
    val defaults: Map<DrawingModel, DrawingPrompts> = emptyMap(),
    val userName: String = "",
    val userWard: String = "",
    val userBio: String = "",
) {
    val activePrompts: DrawingPrompts get() = prompts[naiModel] ?: DrawingPrompts()

    fun withActivePrompts(value: DrawingPrompts): AppSettings =
        copy(prompts = prompts + (naiModel to value))

    /** The server merges top-level keys; user_profile is a single, replaceable object. */
    internal fun changesSince(previous: AppSettings, accountMode: Boolean): JSONObject = JSONObject().apply {
        fun changed(key: String, old: Any, new: Any) {
            if (old != new) put(key, new)
        }
        changed("llm_model", previous.llmModel, llmModel)
        changed("pro_profile_model", previous.proProfileModel, proProfileModel)
        changed("world_agent_model", previous.worldAgentModel, worldAgentModel)
        changed("llm_idle_timeout_sec", previous.llmIdleTimeoutSec, llmIdleTimeoutSec)
        changed("llm_temperature", previous.llmTemperature, llmTemperature)
        changed("llm_system_extra", previous.llmSystemExtra, llmSystemExtra)
        changed("world_awareness_enabled", previous.worldAwarenessEnabled, worldAwarenessEnabled)
        changed("proactive_line_enabled", previous.proactiveLineEnabled, proactiveLineEnabled)
        if (accountMode) changed("nai_model", previous.naiModel.id, naiModel.id)
        changed("nai_effort", previous.naiEffort, naiEffort)
        changed("nai_use_style", previous.naiUseStyle, naiUseStyle)
        for ((model, current) in prompts) {
            val old = previous.prompts[model] ?: DrawingPrompts()
            val key = model.prefix
            changed("${key}_style_prefix", old.style, current.style)
            changed("${key}_negative_prompt", old.negative, current.negative)
        }
        if (userName != previous.userName || userWard != previous.userWard || userBio != previous.userBio) {
            put("user_profile", JSONObject().put("name", userName).put("ward", userWard).put("bio", userBio))
        }
    }

    companion object {
        fun fromJson(o: JSONObject): AppSettings {
            val profile = o.optJSONObject("user_profile") ?: JSONObject()
            val active = DrawingModel.entries.find { it.id == o.optString("nai_model") } ?: DrawingModel.V5
            val defaults = buildMap {
                for (model in DrawingModel.entries) {
                    val style = o.opt("default_${model.prefix}_style_prefix") as? String ?: continue
                    val negative = o.opt("default_${model.prefix}_negative_prompt") as? String ?: continue
                    put(model, DrawingPrompts(style, negative))
                }
            }
            // A blank string is an intentional clear. Old servers only supplied the current model.
            val prompts = DrawingModel.entries.associateWith { model ->
                fun read(field: String): String =
                    (o.opt("${model.prefix}_$field") as? String)
                        ?: (if (model == active) o.opt("nai_$field") as? String else null)
                        ?: (o.opt("default_${model.prefix}_$field") as? String).orEmpty()
                DrawingPrompts(read("style_prefix"), read("negative_prompt"))
            }
            fun steps(key: String) = o.optInt(key, 0).takeIf { it > 0 }
            fun number(key: String) = o.optDouble(key, Double.NaN).takeIf { it.isFinite() }
            return AppSettings(
                llmModel = o.optString("llm_model", ""),
                proProfileModel = o.optString("pro_profile_model", ""),
                worldAgentModel = o.optString("world_agent_model", ""),
                llmIdleTimeoutSec = o.optInt("llm_idle_timeout_sec", 60),
                llmTemperature = o.optDouble("llm_temperature", 0.85),
                llmSystemExtra = o.optString("llm_system_extra", ""),
                worldAwarenessEnabled = o.optBoolean("world_awareness_enabled", true),
                proactiveLineEnabled = o.optBoolean("proactive_line_enabled", true),
                naiModel = active,
                naiEffort = o.optString("nai_effort", "medium"),
                naiUseStyle = o.optBoolean("nai_use_style", true),
                drawingParameters = DrawingParameters(
                    mediumSteps = steps("nai_steps_medium"),
                    highSteps = steps("nai_steps_high"),
                    v45Steps = steps("nai_v45_steps"),
                    v45Scale = number("nai_v45_scale"),
                    v45Rescale = number("nai_v45_cfg_rescale"),
                ),
                prompts = prompts,
                defaults = defaults,
                userName = profile.optString("name", ""),
                userWard = profile.optString("ward", ""),
                userBio = profile.optString("bio", ""),
            )
        }
    }
}
