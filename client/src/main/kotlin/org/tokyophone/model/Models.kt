package org.tokyophone.model

import org.json.JSONArray
import org.json.JSONObject

data class LifeAnchor(
    val title: String = "",
    val detail: String = "",
)

data class ProProfile(
    val selfNarration: String = "",
    val voiceSocial: List<String> = emptyList(),
    val voiceInner: List<String> = emptyList(),
    val voiceOthers: List<String> = emptyList(),
    val authorNotes: String = "",
    val lifeAnchors: List<LifeAnchor> = emptyList(),
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("self_narration", selfNarration)
        put("voice_social", JSONArray(voiceSocial))
        put("voice_inner", JSONArray(voiceInner))
        put("voice_others", JSONArray(voiceOthers))
        put("author_notes", authorNotes)
        put(
            "life_anchors",
            JSONArray().apply {
                lifeAnchors.forEach { a -> put(JSONObject().put("title", a.title).put("detail", a.detail)) }
            },
        )
    }

    companion object {
        fun fromJson(obj: JSONObject?): ProProfile {
            if (obj == null) return ProProfile()
            val arr = obj.optJSONArray("life_anchors")
            val anchors = buildList {
                if (arr != null) {
                    for (i in 0 until arr.length()) {
                        val item = arr.opt(i)
                        if (item is JSONObject) {
                            val d = item.optString("detail", "").trim()
                            if (d.isNotEmpty()) add(LifeAnchor(item.optString("title", "生活锚点").trim(), d))
                        } else if (item is String && item.isNotBlank()) {
                            add(LifeAnchor("生活锚点", item.trim()))
                        }
                    }
                }
            }
            return ProProfile(
                selfNarration = obj.optString("self_narration", ""),
                voiceSocial = obj.optJSONArray("voice_social").toStringList(),
                voiceInner = obj.optJSONArray("voice_inner").toStringList(),
                voiceOthers = obj.optJSONArray("voice_others").toStringList(),
                authorNotes = obj.optString("author_notes", ""),
                lifeAnchors = anchors,
            )
        }
    }
}

data class IntimateStats(
    val isVirgin: Boolean = true,
    val partnerCount: Int = 0,
    val partners: List<String> = emptyList(),
    val userSexCount: Int = 0,
    val userOralCount: Int = 0,
    val userPaizuriCount: Int = 0,
    val userAnalCount: Int = 0,
    val otherSexCount: Int = 0,
    val otherOralCount: Int = 0,
    val otherPaizuriCount: Int = 0,
    val otherAnalCount: Int = 0,
    val relationshipStatus: String = "单身",
    val relationshipNote: String = "",
    val virginityLostNote: String = "",
) {
    val sexCount: Int get() = if (isVirgin) 0 else (userSexCount + otherSexCount)
    val oralCount: Int get() = userOralCount + otherOralCount
    val paizuriCount: Int get() = userPaizuriCount + otherPaizuriCount
    val analCount: Int get() = userAnalCount + otherAnalCount

    fun toJson(): JSONObject = JSONObject().apply {
        put("is_virgin", isVirgin)
        put("partner_count", partnerCount)
        put("partners", JSONArray(partners))
        put("user_sex_count", if (isVirgin) 0 else userSexCount)
        put("user_oral_count", userOralCount)
        put("user_paizuri_count", userPaizuriCount)
        put("user_anal_count", userAnalCount)
        put("other_sex_count", if (isVirgin) 0 else otherSexCount)
        put("other_oral_count", otherOralCount)
        put("other_paizuri_count", otherPaizuriCount)
        put("other_anal_count", otherAnalCount)
        put("sex_count", sexCount)
        put("oral_count", oralCount)
        put("paizuri_count", paizuriCount)
        put("anal_count", analCount)
        put("relationship_status", relationshipStatus.ifBlank { "单身" })
        put("relationship_note", relationshipNote)
        put("virginity_lost_note", virginityLostNote)
    }

    companion object {
        fun fromJson(o: JSONObject?): IntimateStats {
            if (o == null || o.length() == 0) return IntimateStats()
            val pCount = o.optInt("partner_count", 0).coerceAtLeast(0)
            val pList = o.optJSONArray("partners").toStringList()
            val hasSplit = o.has("other_sex_count") || o.has("other_oral_count")
            val uSex: Int
            val oSex: Int
            val uOral: Int
            val oOral: Int
            val uPai: Int
            val oPai: Int
            val uAnal: Int
            val oAnal: Int
            if (hasSplit) {
                uSex = o.optInt("user_sex_count", 0).coerceAtLeast(0)
                oSex = o.optInt("other_sex_count", 0).coerceAtLeast(0)
                uOral = o.optInt("user_oral_count", 0).coerceAtLeast(0)
                oOral = o.optInt("other_oral_count", 0).coerceAtLeast(0)
                uPai = o.optInt("user_paizuri_count", 0).coerceAtLeast(0)
                oPai = o.optInt("other_paizuri_count", 0).coerceAtLeast(0)
                uAnal = o.optInt("user_anal_count", 0).coerceAtLeast(0)
                oAnal = o.optInt("other_anal_count", 0).coerceAtLeast(0)
            } else {
                val legacySex = o.optInt("sex_count", 0).coerceAtLeast(0)
                val legacyOral = o.optInt("oral_count", 0).coerceAtLeast(0)
                val legacyPai = o.optInt("paizuri_count", 0).coerceAtLeast(0)
                val legacyAnal = o.optInt("anal_count", 0).coerceAtLeast(0)
                val onlyUserPartner = pList.size == 1 && pList[0].trim().lowercase() in setOf("你", "用户", "玩家", "主角", "you", "user")
                if (onlyUserPartner && pCount <= 1 && !o.has("user_sex_count")) {
                    uSex = legacySex; oSex = 0
                    uOral = legacyOral; oOral = 0
                    uPai = legacyPai; oPai = 0
                    uAnal = legacyAnal; oAnal = 0
                } else {
                    uSex = o.optInt("user_sex_count", 0).coerceAtLeast(0)
                    oSex = (legacySex - uSex).coerceAtLeast(0)
                    uOral = o.optInt("user_oral_count", 0).coerceAtLeast(0)
                    oOral = (legacyOral - uOral).coerceAtLeast(0)
                    uPai = o.optInt("user_paizuri_count", 0).coerceAtLeast(0)
                    oPai = (legacyPai - uPai).coerceAtLeast(0)
                    uAnal = o.optInt("user_anal_count", 0).coerceAtLeast(0)
                    oAnal = (legacyAnal - uAnal).coerceAtLeast(0)
                }
            }
            val totSex = uSex + oSex
            val isV = if (totSex > 0) false else o.optBoolean("is_virgin", true)
            val rel = o.optString("relationship_status", "").ifBlank { "单身" }
            return IntimateStats(
                isVirgin = isV,
                partnerCount = pCount,
                partners = pList,
                userSexCount = if (isV) 0 else uSex,
                userOralCount = uOral,
                userPaizuriCount = uPai,
                userAnalCount = uAnal,
                otherSexCount = if (isV) 0 else oSex,
                otherOralCount = oOral,
                otherPaizuriCount = oPai,
                otherAnalCount = oAnal,
                relationshipStatus = rel,
                relationshipNote = o.optString("relationship_note", ""),
                virginityLostNote = o.optString("virginity_lost_note", ""),
            )
        }
    }
}

data class NsfwPreferences(
    val style: String = "",
    val dynamics: String = "",
    val turnOns: List<String> = emptyList(),
    val fetishTags: List<String> = emptyList(),
    val pacing: String = "",
    val limits: String = "",
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("style", style)
        put("dynamics", dynamics)
        put("turn_ons", JSONArray(turnOns))
        put("fetish_tags", JSONArray(fetishTags))
        put("pacing", pacing)
        put("limits", limits)
    }

    companion object {
        fun fromJson(obj: JSONObject?): NsfwPreferences {
            if (obj == null) return NsfwPreferences()
            return NsfwPreferences(
                style = obj.optString("style", ""),
                dynamics = obj.optString("dynamics", ""),
                turnOns = obj.optJSONArray("turn_ons").toStringList(),
                fetishTags = obj.optJSONArray("fetish_tags").toStringList(),
                pacing = obj.optString("pacing", ""),
                limits = obj.optString("limits", ""),
            )
        }
    }
}

data class AppsEnabled(
    val line: Boolean = true,
    val x: Boolean = false,
    val onlyfans: Boolean = false,
    val phub: Boolean = false,
    val dating: Boolean = false,
    val velvet: Boolean = false,
    val pure: Boolean = false,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("line", line)
        put("x", x)
        put("onlyfans", onlyfans)
        put("phub", phub)
        put("dating", dating)
        put("velvet", velvet)
        put("pure", pure)
    }

    companion object {
        fun fromJson(obj: JSONObject?): AppsEnabled {
            if (obj == null) return AppsEnabled()
            return AppsEnabled(
                line = obj.optBoolean("line", true),
                x = obj.optBoolean("x", false),
                onlyfans = obj.optBoolean("onlyfans", false),
                phub = obj.optBoolean("phub", false),
                dating = obj.optBoolean("dating", false),
                velvet = obj.optBoolean("velvet", false),
                pure = obj.optBoolean("pure", false),
            )
        }
    }
}

data class DatingPrompt(val q: String, val a: String)

data class CharacterProfile(
    val id: String,
    val name: String,
    val englishName: String = "",
    val age: Int = 24,
    val nationality: String = "日本",
    val tokyoWard: String = "涩谷",
    val occupation: String = "",
    val secretSide: String = "",

    val heightCm: Int = 165,
    val weightKg: Int = 48,
    val cupSize: String = "D",
    val bustCm: Int = 88,
    val waistCm: Int = 58,
    val hipCm: Int = 89,
    val bodyNotes: String = "",
    val hairEyesMarks: String = "",
    val styleMarks: String = "",
    val platformPersona: String = "",
    val creatorNiche: String = "",

    val publicPersona: String = "",
    val privatePersona: String = "",
    val personalityTags: List<String> = emptyList(),
    val speechStyle: String = "",
    val speechSamples: List<String> = emptyList(),
    val backstory: String = "",
    val hobbies: List<String> = emptyList(),
    val dailySchedule: String = "",
    val flawsAndQuirks: String = "",
    val boundaries: String = "",

    val nsfwPreferences: NsfwPreferences = NsfwPreferences(),
    val proProfile: ProProfile = ProProfile(),
    val intimateStats: IntimateStats = IntimateStats(),

    val naiIdentityTags: String = "",
    val naiFaceclaimTag: String = "",
    val naiFaceclaimUc: String = "",
    val naiOutfitEveryday: String = "",
    val naiOutfitPrivate: String = "",
    val naiOutfitGlam: String = "",
    val naiExtraUc: String = "",

    val appsEnabled: AppsEnabled = AppsEnabled(),

    val xHandle: String = "",
    val xDisplayName: String = "",
    val xBio: String = "",
    val xVerified: Boolean = false,
    val xFollowers: Int = 0,
    val xFollowing: Boolean = false,
    val xAltHandle: String = "",
    val xAltDisplayName: String = "",
    val xAltBio: String = "",

    val ofHandle: String = "",
    val ofBio: String = "",
    val ofPriceUsd: Double = 14.99,
    val ofSubscribed: Boolean = false,

    val phubChannel: String = "",
    val phubSubscribers: Int = 0,

    val datingBio: String = "",
    val datingPrompts: List<DatingPrompt> = emptyList(),
    val datingDistanceKm: Double = 2.0,
    val datingStatus: String = "unseen",

    val velvetAvailable: Boolean = false,
    val velvetRateJpy: Int = 45000,
    val velvetTier: String = "Gold",
    val velvetLanguages: List<String> = emptyList(),
    val velvetTags: List<String> = emptyList(),
    val velvetBooked: Boolean = false,
    val pureAliases: List<String> = emptyList(),

    val mood: String = "轻松",
    val lineUnlocked: Boolean = false,
    val altUnlocked: Boolean = false,
    val isLocked: Boolean = false,
    val isEnabled: Boolean = true,
    val castPack: String = "tokyo",
    val isExpanding: Boolean = false,

    val avatarUrl: String = "",
    val coverUrl: String = "",
    val source: String = "preset",
    val gender: String = "female",
) {
    val isMale: Boolean get() = gender.equals("male", ignoreCase = true)
    val bodySummary: String get() = if (isMale) "男 · ${age}岁${if (occupation.isNotBlank()) " · $occupation" else ""}" else "${heightCm}cm · ${cupSize}杯 · B${bustCm}/W${waistCm}/H${hipCm}"

    fun toJson(): JSONObject = JSONObject().apply {
        put("id", id)
        put("gender", gender)
        put("name", name)
        put("english_name", englishName)
        put("age", age)
        put("nationality", nationality)
        put("tokyo_ward", tokyoWard)
        put("occupation", occupation)
        put("secret_side", secretSide)
        put("height_cm", heightCm)
        put("weight_kg", weightKg)
        put("cup_size", cupSize)
        put("bust_cm", bustCm)
        put("waist_cm", waistCm)
        put("hip_cm", hipCm)
        put("body_notes", bodyNotes)
        put("hair_eyes_marks", hairEyesMarks)
        put("style_marks", styleMarks)
        put("platform_persona", platformPersona)
        put("creator_niche", creatorNiche)
        put("public_persona", publicPersona)
        put("private_persona", privatePersona)
        put("personality_tags", JSONArray(personalityTags))
        put("speech_style", speechStyle)
        put("speech_samples", JSONArray(speechSamples))
        put("backstory", backstory)
        put("hobbies", JSONArray(hobbies))
        put("daily_schedule", dailySchedule)
        put("flaws_and_quirks", flawsAndQuirks)
        put("boundaries", boundaries)
        put("nsfw_preferences", nsfwPreferences.toJson())
        put("pro_profile", proProfile.toJson())
        put("intimate_stats", intimateStats.toJson())
        put("nai_identity_tags", naiIdentityTags)
        put("nai_faceclaim_tag", naiFaceclaimTag)
        put("nai_faceclaim_uc", naiFaceclaimUc)
        put("nai_outfit_everyday", naiOutfitEveryday)
        put("nai_outfit_private", naiOutfitPrivate)
        put("nai_outfit_glam", naiOutfitGlam)
        put("nai_extra_uc", naiExtraUc)
        put("apps_enabled", appsEnabled.toJson())
        put("x_handle", xHandle)
        put("x_display_name", xDisplayName)
        put("x_bio", xBio)
        put("x_verified", xVerified)
        put("x_followers", xFollowers)
        put("x_following", xFollowing)
        put("x_alt_handle", xAltHandle)
        put("x_alt_display_name", xAltDisplayName)
        put("x_alt_bio", xAltBio)
        put("of_handle", ofHandle)
        put("of_bio", ofBio)
        put("of_price_usd", ofPriceUsd)
        put("of_subscribed", ofSubscribed)
        put("phub_channel", phubChannel)
        put("phub_subscribers", phubSubscribers)
        put("dating_bio", datingBio)
        put("dating_prompts", JSONArray().apply {
            datingPrompts.forEach { p -> put(JSONObject().put("q", p.q).put("a", p.a)) }
        })
        put("dating_distance_km", datingDistanceKm)
        put("dating_status", datingStatus)
        put("velvet_available", velvetAvailable)
        put("velvet_rate_jpy", velvetRateJpy)
        put("velvet_tier", velvetTier)
        put("velvet_languages", JSONArray(velvetLanguages))
        put("velvet_tags", JSONArray(velvetTags))
        put("velvet_booked", velvetBooked)
        put("pure_aliases", JSONArray(pureAliases))
        put("mood", mood)
        put("line_unlocked", lineUnlocked)
        put("alt_unlocked", altUnlocked)
        put("is_locked", isLocked)
        put("is_enabled", isEnabled)
        put("cast_pack", castPack)
        put("avatar_url", avatarUrl)
        put("cover_url", coverUrl)
        put("source", source)
    }

    companion object {
        fun fromJson(o: JSONObject): CharacterProfile {
            val promptsArr = o.optJSONArray("dating_prompts")
            val prompts = buildList {
                if (promptsArr != null) {
                    for (i in 0 until promptsArr.length()) {
                        val p = promptsArr.optJSONObject(i) ?: continue
                        add(DatingPrompt(p.optString("q", ""), p.optString("a", "")))
                    }
                }
            }
            return CharacterProfile(
                id = o.optString("id"),
                gender = o.optString("gender", "female").ifBlank { "female" },
                name = o.optString("name"),
                englishName = o.optString("english_name", ""),
                age = o.optInt("age", 24),
                nationality = o.optString("nationality", "日本"),
                tokyoWard = o.optString("tokyo_ward", "涩谷"),
                occupation = o.optString("occupation", ""),
                secretSide = o.optString("secret_side", ""),
                heightCm = o.optInt("height_cm", 165),
                weightKg = o.optInt("weight_kg", 48),
                cupSize = o.optString("cup_size", "D"),
                bustCm = o.optInt("bust_cm", 88),
                waistCm = o.optInt("waist_cm", 58),
                hipCm = o.optInt("hip_cm", 89),
                bodyNotes = o.optString("body_notes", ""),
                hairEyesMarks = o.optString("hair_eyes_marks", ""),
                styleMarks = o.optString("style_marks", ""),
                platformPersona = o.optString("platform_persona", ""),
                creatorNiche = o.optString("creator_niche", ""),
                publicPersona = o.optString("public_persona", ""),
                privatePersona = o.optString("private_persona", ""),
                personalityTags = o.optJSONArray("personality_tags").toStringList(),
                speechStyle = o.optString("speech_style", ""),
                speechSamples = o.optJSONArray("speech_samples").toStringList(),
                backstory = o.optString("backstory", ""),
                hobbies = o.optJSONArray("hobbies").toStringList(),
                dailySchedule = o.optString("daily_schedule", ""),
                flawsAndQuirks = o.optString("flaws_and_quirks", ""),
                boundaries = o.optString("boundaries", ""),
                nsfwPreferences = NsfwPreferences.fromJson(o.optJSONObject("nsfw_preferences")),
                proProfile = ProProfile.fromJson(o.optJSONObject("pro_profile")),
                intimateStats = IntimateStats.fromJson(o.optJSONObject("intimate_stats")),
                naiIdentityTags = o.optString("nai_identity_tags", ""),
                naiFaceclaimTag = o.optString("nai_faceclaim_tag", ""),
                naiFaceclaimUc = o.optString("nai_faceclaim_uc", ""),
                naiOutfitEveryday = o.optString("nai_outfit_everyday", ""),
                naiOutfitPrivate = o.optString("nai_outfit_private", ""),
                naiOutfitGlam = o.optString("nai_outfit_glam", ""),
                naiExtraUc = o.optString("nai_extra_uc", ""),
                appsEnabled = AppsEnabled.fromJson(o.optJSONObject("apps_enabled")),
                xHandle = o.optString("x_handle", ""),
                xDisplayName = o.optString("x_display_name", ""),
                xBio = o.optString("x_bio", ""),
                xVerified = o.optBoolean("x_verified", false),
                xFollowers = o.optInt("x_followers", 0),
                xFollowing = o.optBoolean("x_following", false),
                xAltHandle = o.optString("x_alt_handle", ""),
                xAltDisplayName = o.optString("x_alt_display_name", ""),
                xAltBio = o.optString("x_alt_bio", ""),
                ofHandle = o.optString("of_handle", ""),
                ofBio = o.optString("of_bio", ""),
                ofPriceUsd = o.optDouble("of_price_usd", 0.0),
                ofSubscribed = o.optBoolean("of_subscribed", false),
                phubChannel = o.optString("phub_channel", ""),
                phubSubscribers = o.optInt("phub_subscribers", 0),
                datingBio = o.optString("dating_bio", ""),
                datingPrompts = prompts,
                datingDistanceKm = o.optDouble("dating_distance_km", 2.0),
                datingStatus = o.optString("dating_status", "unseen"),
                velvetAvailable = o.optBoolean("velvet_available", false),
                velvetRateJpy = o.optInt("velvet_rate_jpy", 0),
                velvetTier = o.optString("velvet_tier", ""),
                velvetLanguages = o.optJSONArray("velvet_languages").toStringList(),
                velvetTags = o.optJSONArray("velvet_tags").toStringList(),
                velvetBooked = o.optBoolean("velvet_booked", false),
                pureAliases = o.optJSONArray("pure_aliases").toStringList(),
                mood = o.optString("mood", "轻松"),
                lineUnlocked = o.optBoolean("line_unlocked", false),
                altUnlocked = o.optBoolean("alt_unlocked", false),
                isLocked = o.optBoolean("is_locked", false),
                isEnabled = o.optBoolean("is_enabled", true),
                castPack = o.optString("cast_pack", "tokyo"),
                isExpanding = o.optBoolean("is_expanding", false),
                avatarUrl = o.optString("avatar_url", ""),
                coverUrl = o.optString("cover_url", ""),
                source = o.optString("source", "preset"),
            )
        }
    }
}

fun CharacterProfile.matchesStudioSearch(rawQuery: String): Boolean {
    val q = rawQuery.trim().lowercase()
    if (q.isEmpty()) return true
    val hay = buildString {
        append(name).append(' ')
        append(englishName).append(' ')
        append(tokyoWard).append(' ')
        append(nationality).append(' ')
        append(occupation).append(' ')
        append(secretSide).append(' ')
        append(cupSize).append("杯 ")
        append(publicPersona).append(' ')
        append(privatePersona).append(' ')
        append(xHandle).append(' ').append(xDisplayName).append(' ')
        append(xAltHandle).append(' ').append(xAltDisplayName).append(' ')
        append(ofHandle).append(' ').append(phubChannel).append(' ')
        append(pureAliases.joinToString(" ")).append(' ')
        append(intimateStats.relationshipStatus).append(' ')
        append(intimateStats.relationshipNote).append(' ')
        append(nsfwPreferences.fetishTags.joinToString(" "))
    }.lowercase()

    if (Regex("人妻|已婚|太太|少妇|新婚|有夫").containsMatchIn(q)) {
        val married = intimateStats.relationshipStatus == "已婚" ||
            (Regex("已婚|人妻|新婚|有夫之妇|丈夫|老公|嫁给|婚戒|婚后|瞒着先生|太太").containsMatchIn(hay) &&
                !Regex("未婚|前夫|离异|单身主义").containsMatchIn(hay))
        if (!married) return false
        val rest = q.replace(Regex("人妻|已婚|太太|少妇|新婚|有夫之妇|有夫"), "").trim()
        return rest.isEmpty() || hay.contains(rest)
    }
    return q.split(Regex("\\s+")).filter { it.isNotBlank() }.all { hay.contains(it) }
}

data class ShareablePostPayload(
    val itemType: String, // "x" | "x_alt" | "onlyfans" | "phub"
    val itemId: String,
    val authorCharId: String = "",
    val authorName: String = "",
    val authorAvatar: String = "",
    val handle: String = "",
    val title: String = "",
    val subtitle: String = "",
    val previewUrl: String = "",
    val coCreators: List<Pair<String, String>> = emptyList(), // (charId, name)
)

data class PlatformCard(
    val platform: String,
    val charId: String,
    val charName: String,
    val avatarUrl: String = "",
    val handle: String = "",
    val title: String = "",
    val subtitle: String = "",
    val note: String = "",
    val newlyJoined: Boolean = false,
    val cardKind: String = "",
    val itemId: String = "",
    val previewUrl: String = "",
) {
    companion object {
        fun fromRaw(raw: Any?): PlatformCard? {
            val o = when (raw) {
                is JSONObject -> raw
                is String -> raw.trim().takeIf { it.startsWith("{") }?.let { runCatching { JSONObject(it) }.getOrNull() }
                else -> null
            } ?: return null
            val p = o.optString("platform", "").trim()
            if (p.isBlank()) return null
            return PlatformCard(
                platform = p,
                charId = o.optString("char_id", ""),
                charName = o.optString("char_name", ""),
                avatarUrl = o.optString("avatar_url", ""),
                handle = o.optString("handle", ""),
                title = o.optString("title", ""),
                subtitle = o.optString("subtitle", ""),
                note = o.optString("note", ""),
                newlyJoined = o.optBoolean("newly_joined", false),
                cardKind = o.optString("card_kind", ""),
                itemId = o.optString("item_id", ""),
                previewUrl = o.optString("preview_url", ""),
            )
        }
    }
}

data class LineMessage(
    val id: String,
    val characterId: String,
    val channel: String = "line",
    val sender: String,
    val content: String,
    val imageUrl: String = "",
    val imageCaption: String = "",
    val imageSceneTags: String = "",
    val outfitMode: String = "everyday",
    val platformCard: PlatformCard? = null,
    val isRead: Boolean = true,
    val createdAt: Long = 0L,
    val worldTimeMs: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject) = LineMessage(
            id = o.optString("id"),
            characterId = o.optString("character_id"),
            channel = o.optString("channel", "line").ifBlank { "line" },
            sender = o.optString("sender"),
            content = o.optString("content", ""),
            imageUrl = o.optString("image_url", ""),
            imageCaption = o.optString("image_caption", ""),
            imageSceneTags = o.optString("image_scene_tags", ""),
            outfitMode = o.optString("outfit_mode", "everyday"),
            platformCard = PlatformCard.fromRaw(o.opt("platform_card")),
            isRead = o.optInt("is_read", 0) != 0,
            createdAt = o.optLong("created_at", 0L),
            worldTimeMs = o.optLong("world_time_ms", 0L),
        )
    }
}

data class LineChatPreview(
    val character: CharacterProfile,
    val lastMessage: LineMessage?,
    val unreadCount: Int,
    val channel: String = "line",
    val pureBeacon: PureBeacon? = null,
)

data class XComment(
    val id: String,
    val postId: String,
    val characterId: String?,
    val authorName: String,
    val handle: String,
    val content: String,
    val likes: Int,
    val createdAt: Long,
    val worldTimeMs: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject) = XComment(
            id = o.optString("id"),
            postId = o.optString("post_id"),
            characterId = o.optString("character_id", "").ifBlank { null },
            authorName = o.optString("author_name"),
            handle = o.optString("handle"),
            content = o.optString("content"),
            likes = o.optInt("likes", 0),
            createdAt = o.optLong("created_at", 0L),
            worldTimeMs = o.optLong("world_time_ms", 0L),
        )
    }
}

data class XPost(
    val id: String,
    val characterId: String?,
    val isAlt: Boolean,
    val authorName: String,
    val handle: String,
    val verified: Boolean,
    val content: String,
    val topic: String,
    val hasPhoto: Boolean,
    val sceneTags: String,
    val outfitMode: String,
    val imageUrl: String,
    val likes: Int,
    val reposts: Int,
    val views: Int,
    val likedByUser: Boolean,
    val repostedByUser: Boolean,
    val avatarUrl: String,
    val isFollowing: Boolean,
    val comments: List<XComment>,
    val createdAt: Long,
    val worldTimeMs: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject): XPost {
            val cmtsArr = o.optJSONArray("comments")
            val cmts = buildList {
                if (cmtsArr != null) {
                    for (i in 0 until cmtsArr.length()) {
                        cmtsArr.optJSONObject(i)?.let { add(XComment.fromJson(it)) }
                    }
                }
            }
            return XPost(
                id = o.optString("id"),
                characterId = o.optString("character_id", "").ifBlank { null },
                isAlt = o.optBoolean("is_alt", false),
                authorName = o.optString("author_name"),
                handle = o.optString("handle"),
                verified = o.optBoolean("verified", false),
                content = o.optString("content"),
                topic = o.optString("topic", ""),
                hasPhoto = o.optBoolean("has_photo", false),
                sceneTags = o.optString("scene_tags", ""),
                outfitMode = o.optString("outfit_mode", "everyday"),
                imageUrl = o.optString("image_url", ""),
                likes = o.optInt("likes", 0),
                reposts = o.optInt("reposts", 0),
                views = o.optInt("views", 0),
                likedByUser = o.optBoolean("liked_by_user", false),
                repostedByUser = o.optBoolean("reposted_by_user", false),
                avatarUrl = o.optString("avatar_url", ""),
                isFollowing = o.optBoolean("is_following", false),
                comments = cmts,
                createdAt = o.optLong("created_at", 0L),
                worldTimeMs = o.optLong("world_time_ms", 0L),
            )
        }
    }
}

data class OfGalleryPhoto(
    val url: String,
    val angleLabel: String = "",
    val sceneTags: String = "",
    val createdAt: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject) = OfGalleryPhoto(
            url = o.optString("url", ""),
            angleLabel = o.optString("angle_label", ""),
            sceneTags = o.optString("scene_tags", ""),
            createdAt = o.optLong("created_at", 0L),
        )
    }
}

data class OfPost(
    val id: String,
    val characterId: String,
    val caption: String,
    val isPpv: Boolean,
    val ppvPriceUsd: Double,
    val unlocked: Boolean,
    val sceneTags: String,
    val outfitMode: String,
    val imageUrl: String,
    val gallery: List<OfGalleryPhoto> = emptyList(),
    val pendingShotsCount: Int = 0,
    val likes: Int,
    val likedByUser: Boolean,
    val creatorName: String,
    val creatorHandle: String,
    val creatorAvatar: String,
    val creatorCup: String,
    val creatorBwh: String,
    val createdAt: Long,
    val worldTimeMs: Long = 0L,
) {
    val allPhotos: List<OfGalleryPhoto>
        get() = when {
            gallery.isNotEmpty() -> gallery
            imageUrl.isNotBlank() -> listOf(OfGalleryPhoto(url = imageUrl, angleLabel = "封面", sceneTags = sceneTags, createdAt = createdAt))
            else -> emptyList()
        }

    companion object {
        fun fromJson(o: JSONObject): OfPost {
            val gArr = o.optJSONArray("gallery")
            val gal = if (gArr != null) {
                List(gArr.length()) { OfGalleryPhoto.fromJson(gArr.getJSONObject(it)) }.filter { it.url.isNotBlank() }
            } else emptyList()
            return OfPost(
                id = o.optString("id"),
                characterId = o.optString("character_id"),
                caption = o.optString("caption"),
                isPpv = o.optBoolean("is_ppv", false),
                ppvPriceUsd = o.optDouble("ppv_price_usd", 0.0),
                unlocked = o.optBoolean("unlocked", true),
                sceneTags = o.optString("scene_tags", ""),
                outfitMode = o.optString("outfit_mode", "private"),
                imageUrl = o.optString("image_url", ""),
                gallery = gal,
                pendingShotsCount = o.optInt("pending_shots_count", 0),
                likes = o.optInt("likes", 0),
                likedByUser = o.optBoolean("liked_by_user", false),
                creatorName = o.optString("creator_name", ""),
                creatorHandle = o.optString("creator_handle", ""),
                creatorAvatar = o.optString("creator_avatar", ""),
                creatorCup = o.optString("creator_cup", ""),
                creatorBwh = o.optString("creator_bwh", ""),
                createdAt = o.optLong("created_at", 0L),
                worldTimeMs = o.optLong("world_time_ms", 0L),
            )
        }
    }
}

data class PhubComment(
    val id: String,
    val authorName: String,
    val content: String,
    val likes: Int,
    val createdAt: Long,
    val worldTimeMs: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject) = PhubComment(
            id = o.optString("id"),
            authorName = o.optString("author_name"),
            content = o.optString("content"),
            likes = o.optInt("likes", 0),
            createdAt = o.optLong("created_at", 0L),
            worldTimeMs = o.optLong("world_time_ms", 0L),
        )
    }
}

data class PhubCreator(
    val id: String,
    val name: String,
    val channelName: String,
    val avatarUrl: String = "",
    val cupSize: String = "",
    val age: Int = 0,
    val tokyoWard: String = "",
    val nationality: String = "",
    val occupation: String = "",
    val bwh: String = "",
    val persona: String = "",
    val subscribers: Int = 0,
    val videoCount: Int = 0,
) {
    companion object {
        fun fromJson(o: JSONObject) = PhubCreator(
            id = o.optString("id"),
            name = o.optString("name", ""),
            channelName = o.optString("channel_name", o.optString("name", "")),
            avatarUrl = o.optString("avatar_url", ""),
            cupSize = o.optString("cup_size", ""),
            age = o.optInt("age", 0),
            tokyoWard = o.optString("tokyo_ward", ""),
            nationality = o.optString("nationality", ""),
            occupation = o.optString("occupation", ""),
            bwh = o.optString("bwh", ""),
            persona = o.optString("persona", ""),
            subscribers = o.optInt("subscribers", 0),
            videoCount = o.optInt("video_count", 0),
        )
    }
}

data class PhubVideo(
    val id: String,
    val characterId: String,
    val channelName: String,
    val title: String,
    val description: String,
    val duration: String,
    val views: Int,
    val ratingPct: Int,
    val category: String,
    val tags: List<String>,
    val sceneTags: String,
    val outfitMode: String,
    val thumbnailUrl: String,
    val creatorName: String,
    val creatorAvatar: String,
    val creatorCup: String,
    val creatorAge: Int = 0,
    val creatorWard: String = "",
    val creatorNationality: String = "",
    val creatorOccupation: String = "",
    val creatorBwh: String = "",
    val creatorPersona: String = "",
    val creatorSecret: String = "",
    val creatorSource: String = "",
    val creatorIsExpanding: Boolean = false,
    val coCreators: List<PhubCreator> = emptyList(),
    val hasAmateurGuest: Boolean = false,
    val comments: List<PhubComment>,
    val createdAt: Long,
    val worldTimeMs: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject): PhubVideo {
            val cmtsArr = o.optJSONArray("comments")
            val cmts = buildList {
                if (cmtsArr != null) {
                    for (i in 0 until cmtsArr.length()) {
                        cmtsArr.optJSONObject(i)?.let { add(PhubComment.fromJson(it)) }
                    }
                }
            }
            val coArr = o.optJSONArray("co_creators")
            val coList = buildList {
                if (coArr != null) {
                    for (i in 0 until coArr.length()) {
                        coArr.optJSONObject(i)?.let { add(PhubCreator.fromJson(it)) }
                    }
                }
            }
            return PhubVideo(
                id = o.optString("id"),
                characterId = o.optString("character_id"),
                channelName = o.optString("channel_name"),
                title = o.optString("title"),
                description = o.optString("description", ""),
                duration = o.optString("duration", "16:20"),
                views = o.optInt("views", 10000),
                ratingPct = o.optInt("rating_pct", 96),
                category = o.optString("category", "Tokyo Solo"),
                tags = o.optJSONArray("tags").toStringList(),
                sceneTags = o.optString("scene_tags", ""),
                outfitMode = o.optString("outfit_mode", "glam"),
                thumbnailUrl = o.optString("thumbnail_url", ""),
                creatorName = o.optString("creator_name", ""),
                creatorAvatar = o.optString("creator_avatar", ""),
                creatorCup = o.optString("creator_cup", ""),
                creatorAge = o.optInt("creator_age", 0),
                creatorWard = o.optString("creator_ward", ""),
                creatorNationality = o.optString("creator_nationality", ""),
                creatorOccupation = o.optString("creator_occupation", ""),
                creatorBwh = o.optString("creator_bwh", ""),
                creatorPersona = o.optString("creator_persona", ""),
                creatorSecret = o.optString("creator_secret", ""),
                creatorSource = o.optString("creator_source", ""),
                creatorIsExpanding = o.optBoolean("creator_is_expanding", false),
                coCreators = coList,
                hasAmateurGuest = o.optBoolean("has_amateur_guest", false),
                comments = cmts,
                createdAt = o.optLong("created_at", 0L),
                worldTimeMs = o.optLong("world_time_ms", 0L),
            )
        }
    }
}

data class VelvetBooking(
    val id: String,
    val characterId: String,
    val characterName: String,
    val characterAvatar: String,
    val ward: String,
    val locationType: String,
    val durationHours: Int,
    val packageName: String,
    val totalJpy: Int,
    val specialNotes: String,
    val status: String,
    val createdAt: Long,
    val worldTimeMs: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject) = VelvetBooking(
            id = o.optString("id"),
            characterId = o.optString("character_id"),
            characterName = o.optString("character_name", ""),
            characterAvatar = o.optString("character_avatar", ""),
            ward = o.optString("ward", ""),
            locationType = o.optString("location_type", ""),
            durationHours = o.optInt("duration_hours", 2),
            packageName = o.optString("package_name", ""),
            totalJpy = o.optInt("total_jpy", 0),
            specialNotes = o.optString("special_notes", ""),
            status = o.optString("status", "confirmed"),
            createdAt = o.optLong("created_at", 0L),
            worldTimeMs = o.optLong("world_time_ms", 0L),
        )
    }
}

data class MediaItem(
    val id: String,
    val characterId: String,
    val appSource: String,
    val title: String,
    val prompt: String,
    val model: String,
    val seed: Long,
    val fileUrl: String,
    val width: Int,
    val height: Int,
    val createdAt: Long,
) {
    companion object {
        fun fromJson(o: JSONObject) = MediaItem(
            id = o.optString("id"),
            characterId = o.optString("character_id", ""),
            appSource = o.optString("app_source", ""),
            title = o.optString("title", ""),
            prompt = o.optString("prompt", ""),
            model = o.optString("model", ""),
            seed = o.optLong("seed", 0L),
            fileUrl = o.optString("file_url", ""),
            width = o.optInt("width", 832),
            height = o.optInt("height", 1216),
            createdAt = o.optLong("created_at", 0L),
        )
    }
}

data class RenderJob(
    val id: String,
    val status: String,
    val title: String,
    val appSource: String,
    val fileUrl: String,
    val error: String,
) {
    companion object {
        fun fromJson(o: JSONObject) = RenderJob(
            id = o.optString("id"),
            status = o.optString("status", "queued"),
            title = o.optString("title", ""),
            appSource = o.optString("app_source", ""),
            fileUrl = o.optString("file_url", ""),
            error = o.optString("error", ""),
        )
    }
}

data class ActivePromise(
    val content: String = "",
    val worldTime: String = "",
    val status: String = "待兑现",
)

data class CharacterCognitiveState(
    val currentLocation: String = "",
    val currentActivity: String = "",
    val currentOutfit: String = "",
    val recentExperience: String = "",
    val innerThought: String = "",
    val userImpression: String = "",
    val knownUserFacts: List<String> = emptyList(),
    val activePromises: List<ActivePromise> = emptyList(),
) {
    val isEmpty: Boolean
        get() = currentLocation.isBlank() && currentActivity.isBlank() && currentOutfit.isBlank() &&
            recentExperience.isBlank() && innerThought.isBlank() && userImpression.isBlank() &&
            knownUserFacts.isEmpty() && activePromises.isEmpty()

    companion object {
        fun fromJson(o: JSONObject?): CharacterCognitiveState {
            if (o == null) return CharacterCognitiveState()
            val pArr = o.optJSONArray("active_promises")
            val promises = buildList {
                if (pArr != null) {
                    for (i in 0 until pArr.length()) {
                        val item = pArr.opt(i)
                        if (item is JSONObject) {
                            val c = item.optString("content", "").trim()
                            if (c.isNotEmpty()) {
                                add(ActivePromise(c, item.optString("world_time", ""), item.optString("status", "待兑现")))
                            }
                        } else if (item is String && item.isNotBlank()) {
                            add(ActivePromise(item.trim()))
                        }
                    }
                }
            }
            val legacyFacts = o.optJSONArray("known_user_facts").toStringList()
            val impression = o.optString("user_impression", "").trim().ifBlank {
                legacyFacts.joinToString("；")
            }
            return CharacterCognitiveState(
                currentLocation = o.optString("current_location", ""),
                currentActivity = o.optString("current_activity", ""),
                currentOutfit = o.optString("current_outfit", ""),
                recentExperience = o.optString("recent_experience", ""),
                innerThought = o.optString("inner_thought", ""),
                userImpression = impression,
                knownUserFacts = legacyFacts,
                activePromises = promises,
            )
        }
    }
}

data class CharacterMemoryItem(
    val id: String,
    val characterId: String,
    val worldTimeMs: Long = 0L,
    val worldTimeLabel: String = "",
    val source: String = "line",
    val kind: String = "event",
    val importance: Int = 3,
    val summary: String = "",
    val createdAt: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject) = CharacterMemoryItem(
            id = o.optString("id"),
            characterId = o.optString("character_id"),
            worldTimeMs = o.optLong("world_time_ms", 0L),
            worldTimeLabel = o.optString("world_time_label", ""),
            source = o.optString("source", "line"),
            kind = o.optString("kind", "event"),
            importance = o.optInt("importance", 3),
            summary = o.optString("summary", ""),
            createdAt = o.optLong("created_at", 0L),
        )
    }
}

data class CharacterMemoryBundle(
    val state: CharacterCognitiveState = CharacterCognitiveState(),
    val memories: List<CharacterMemoryItem> = emptyList(),
    val uncompressedLineCount: Int = 0,
    val worldClock: WorldClock = WorldClock(),
)

data class ExpandingCharacterInfo(
    val id: String,
    val name: String,
    val startedAt: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject) = ExpandingCharacterInfo(
            id = o.optString("id"),
            name = o.optString("name", ""),
            startedAt = o.optLong("started_at", 0L),
        )
    }
}

data class HomeSummary(
    val tokyoTime: String = "",
    val tokyoDate: String = "",
    val worldClock: WorldClock = WorldClock(),
    val lineUnread: Int = 0,
    val dmUnread: Map<String, Int> = emptyMap(),
    val lineContacts: Int = 0,
    val xPosts: Int = 0,
    val ofPosts: Int = 0,
    val phubVideos: Int = 0,
    val datingUnseen: Int = 0,
    val pureOnline: Int = 0,
    val velvetOnline: Int = 0,
    val offlineActive: Int = 0,
    val activeOfflineSession: OfflineSession? = null,
    val charactersTotal: Int = 0,
    val charactersEnabled: Int = 0,
    val mediaTotal: Int = 0,
    val activeRenderCount: Int = 0,
    val runningJobTitle: String = "",
    val expandingCharacters: List<ExpandingCharacterInfo> = emptyList(),
    val llmModel: String = "",
    val naiEffort: String = "medium",
) {
    companion object {
        fun fromJson(o: JSONObject): HomeSummary {
            val b = o.optJSONObject("badges") ?: JSONObject()
            val q = o.optJSONObject("queue") ?: JSONObject()
            val running = q.optJSONObject("running")
            val wc = WorldClock.fromJson(o.optJSONObject("world_clock"))
            val expArr = o.optJSONArray("expanding_characters")
            val expList = buildList {
                if (expArr != null) {
                    for (i in 0 until expArr.length()) {
                        expArr.optJSONObject(i)?.let { add(ExpandingCharacterInfo.fromJson(it)) }
                    }
                }
            }
            val dmObj = b.optJSONObject("dm_unread")
            val dmMap = buildMap {
                if (dmObj != null) {
                    val keys = dmObj.keys()
                    while (keys.hasNext()) {
                        val k = keys.next()
                        put(k, dmObj.optInt(k, 0))
                    }
                }
            }
            return HomeSummary(
                tokyoTime = o.optString("tokyo_time", wc.timeStr),
                tokyoDate = o.optString("tokyo_date", "${wc.dateStr} ${wc.weekdayStr}"),
                worldClock = wc,
                lineUnread = b.optInt("line_unread", 0),
                dmUnread = dmMap,
                lineContacts = b.optInt("line_contacts", 0),
                xPosts = b.optInt("x_posts", 0),
                ofPosts = b.optInt("of_posts", 0),
                phubVideos = b.optInt("phub_videos", 0),
                datingUnseen = b.optInt("dating_unseen", 0),
                pureOnline = b.optInt("pure_online", 0),
                velvetOnline = b.optInt("velvet_online", 0),
                offlineActive = b.optInt("offline_active", 0),
                activeOfflineSession = o.optJSONObject("active_offline_session")?.let { OfflineSession.fromJson(it) },
                charactersTotal = b.optInt("characters_total", 0),
                charactersEnabled = b.optInt("characters_enabled", b.optInt("characters_total", 0)),
                mediaTotal = b.optInt("media_total", 0),
                activeRenderCount = q.optInt("active_count", 0),
                runningJobTitle = running?.optString("title", "") ?: "",
                expandingCharacters = expList,
                llmModel = o.optString("model", ""),
                naiEffort = o.optString("nai_effort", "medium"),
            )
        }
    }
}

data class NaiAccountInfo(
    val tierName: String = "",
    val active: Boolean = false,
    val anlasTotal: Int = 0,
    val energyPercent: Int = -1,
    val energyPurchasedPercent: Int = 0,
    val energyIsNegative: Boolean = false,
    val energyNextSec: Int = 0,
)

data class ModelConnectionInfo(
    val ok: Boolean = false,
    val latencyMs: Int = 0,
    val modelCount: Int = 0,
    val targetModel: String = "",
    val modelFound: Boolean = false,
)

data class AppUpdateInfo(
    val available: Boolean = false,
    val versionCode: Int = 0,
    val versionName: String = "",
    val notes: String = "",
    val apkSize: Long = 0L,
    val apkSha256: String = "",
    val downloadUrl: String = "",
    val githubReleaseUrl: String = "",
    val publishedAt: String = "",
) {
    companion object {
        fun fromJson(o: JSONObject) = AppUpdateInfo(
            available = o.optBoolean("available", false),
            versionCode = o.optInt("version_code", 0),
            versionName = o.optString("version_name", ""),
            notes = o.optString("notes", ""),
            apkSize = o.optLong("apk_size", 0L),
            apkSha256 = o.optString("apk_sha256", "").lowercase(),
            downloadUrl = o.optString("download_url", ""),
            githubReleaseUrl = o.optString("github_release_url", ""),
            publishedAt = o.optString("published_at", ""),
        )
    }
}

data class SaveCharBrief(
    val id: String,
    val name: String,
    val avatarUrl: String = "",
) {
    companion object {
        fun fromJson(o: JSONObject) = SaveCharBrief(
            id = o.optString("id"),
            name = o.optString("name", ""),
            avatarUrl = o.optString("avatar_url", ""),
        )
    }
}

data class SaveSlot(
    val id: String,
    val name: String,
    val kind: String = "manual",
    val note: String = "",
    val isAuto: Boolean = false,
    val worldlineId: String = "wl_1",
    val worldlineLabel: String = "主世界线 α",
    val parentSaveId: String? = null,
    val createdAt: Long = 0L,
    val worldTimeLabel: String = "",
    val worldTimeMs: Long = 0L,
    val charactersCount: Int = 0,
    val wuwaCount: Int = 0,
    val customCount: Int = 0,
    val lineMessagesCount: Int = 0,
    val offlineSessionsCount: Int = 0,
    val memoriesCount: Int = 0,
    val mediaCount: Int = 0,
    val bookingsCount: Int = 0,
    val topCharacters: List<SaveCharBrief> = emptyList(),
    val latestSnippet: String = "",
    val sizeKb: Int = 0,
) {
    companion object {
        fun fromJson(o: JSONObject): SaveSlot {
            val topArr = o.optJSONArray("top_characters")
            val top = if (topArr != null) {
                List(topArr.length()) { SaveCharBrief.fromJson(topArr.getJSONObject(it)) }
            } else emptyList()
            val parentRaw = o.optString("parent_save_id", "").trim()
            return SaveSlot(
                id = o.optString("id"),
                name = o.optString("name", "未命名存档"),
                kind = o.optString("kind", if (o.optBoolean("is_auto", false)) "auto" else "manual"),
                note = o.optString("note", ""),
                isAuto = o.optBoolean("is_auto", false),
                worldlineId = o.optString("worldline_id", "wl_1").ifBlank { "wl_1" },
                worldlineLabel = o.optString("worldline_label", "主世界线 α").ifBlank { "主世界线 α" },
                parentSaveId = if (parentRaw.isBlank() || parentRaw == "null") null else parentRaw,
                createdAt = o.optLong("created_at", 0L),
                worldTimeLabel = o.optString("world_time_label", ""),
                worldTimeMs = o.optLong("world_time_ms", 0L),
                charactersCount = o.optInt("characters_count", 0),
                wuwaCount = o.optInt("wuwa_count", 0),
                customCount = o.optInt("custom_count", 0),
                lineMessagesCount = o.optInt("line_messages_count", 0),
                offlineSessionsCount = o.optInt("offline_sessions_count", 0),
                memoriesCount = o.optInt("memories_count", 0),
                mediaCount = o.optInt("media_count", 0),
                bookingsCount = o.optInt("bookings_count", 0),
                topCharacters = top,
                latestSnippet = o.optString("latest_snippet", ""),
                sizeKb = o.optInt("size_kb", 0),
            )
        }
    }
}

data class WorldlineState(
    val worldlineId: String = "wl_1",
    val worldlineLabel: String = "主世界线 α",
    val activeSaveId: String? = null,
    val worldTimeLabel: String = "",
    val charactersCount: Int = 0,
    val wuwaCount: Int = 0,
    val customCount: Int = 0,
    val lineMessagesCount: Int = 0,
    val offlineSessionsCount: Int = 0,
    val memoriesCount: Int = 0,
    val mediaCount: Int = 0,
    val topCharacters: List<SaveCharBrief> = emptyList(),
    val latestSnippet: String = "",
) {
    companion object {
        fun fromJson(o: JSONObject): WorldlineState {
            val topArr = o.optJSONArray("top_characters")
            val top = if (topArr != null) {
                List(topArr.length()) { SaveCharBrief.fromJson(topArr.getJSONObject(it)) }
            } else emptyList()
            val activeRaw = o.optString("active_save_id", "").trim()
            return WorldlineState(
                worldlineId = o.optString("worldline_id", "wl_1").ifBlank { "wl_1" },
                worldlineLabel = o.optString("worldline_label", "主世界线 α").ifBlank { "主世界线 α" },
                activeSaveId = if (activeRaw.isBlank() || activeRaw == "null") null else activeRaw,
                worldTimeLabel = o.optString("world_time_label", ""),
                charactersCount = o.optInt("characters_count", 0),
                wuwaCount = o.optInt("wuwa_count", 0),
                customCount = o.optInt("custom_count", 0),
                lineMessagesCount = o.optInt("line_messages_count", 0),
                offlineSessionsCount = o.optInt("offline_sessions_count", 0),
                memoriesCount = o.optInt("memories_count", 0),
                mediaCount = o.optInt("media_count", 0),
                topCharacters = top,
                latestSnippet = o.optString("latest_snippet", ""),
            )
        }
    }
}

data class SavesOverview(
    val saves: List<SaveSlot> = emptyList(),
    val currentWorldline: WorldlineState? = null,
)

data class OfflineActionOption(
    val index: Int = 1,
    val emoji: String = "😏",
    val text: String = "",
) {
    companion object {
        fun fromJson(o: JSONObject) = OfflineActionOption(
            index = o.optInt("index", 1),
            emoji = o.optString("emoji", "😏"),
            text = o.optString("text", ""),
        )
    }
}

data class OfflineParticipant(
    val id: String,
    val name: String,
    val avatarUrl: String = "",
    val tokyoWard: String = "",
    val occupation: String = "",
    val mood: String = "",
) {
    companion object {
        fun fromJson(o: JSONObject) = OfflineParticipant(
            id = o.optString("id"),
            name = o.optString("name"),
            avatarUrl = o.optString("avatar_url", ""),
            tokyoWard = o.optString("tokyo_ward", ""),
            occupation = o.optString("occupation", ""),
            mood = o.optString("mood", ""),
        )
    }
}

enum class OfflinePhase {
    ACTIVE, GENERATING, SETTLING, AWAITING_SETTLEMENT, ARCHIVED;

    val canEdit: Boolean get() = this == ACTIVE
    val canSettle: Boolean get() = this == ACTIVE || this == AWAITING_SETTLEMENT
    val canDelete: Boolean get() = this != GENERATING && this != SETTLING
}

data class OfflineSession(
    val id: String,
    val title: String,
    val location: String,
    val characterIds: List<String> = emptyList(),
    val characters: List<OfflineParticipant> = emptyList(),
    val status: String = "active",
    val startedWorldMs: Long = 0L,
    val lastWorldMs: Long = 0L,
    val sceneSummary: String = "",
    val turnCount: Int = 0,
    val updatedAt: Long = 0L,
    val generating: Boolean = false,
    val lastError: String = "",
    val settling: Boolean = false,
    val awaitingSettlement: Boolean = false,
) {
    /** Local jobs can start before the next server snapshot, or come from another device. */
    fun phase(localGeneration: Boolean = false, localSettlement: Boolean = false): OfflinePhase = when {
        settling || localSettlement -> OfflinePhase.SETTLING
        status != "active" -> OfflinePhase.ARCHIVED
        awaitingSettlement -> OfflinePhase.AWAITING_SETTLEMENT
        generating || localGeneration -> OfflinePhase.GENERATING
        else -> OfflinePhase.ACTIVE
    }

    companion object {
        fun fromJson(o: JSONObject): OfflineSession {
            val cArr = o.optJSONArray("characters")
            val chars = buildList {
                if (cArr != null) {
                    for (i in 0 until cArr.length()) {
                        cArr.optJSONObject(i)?.let { add(OfflineParticipant.fromJson(it)) }
                    }
                }
            }
            return OfflineSession(
                id = o.optString("id"),
                title = o.optString("title", "线下场景"),
                location = o.optString("location", "东京"),
                characterIds = o.optJSONArray("character_ids").toStringList(),
                characters = chars,
                status = o.optString("status", "active"),
                startedWorldMs = o.optLong("started_world_ms", 0L),
                lastWorldMs = o.optLong("last_world_ms", 0L),
                sceneSummary = o.optString("scene_summary", ""),
                turnCount = o.optInt("turn_count", 0),
                updatedAt = o.optLong("updated_at", 0L),
                settling = o.optBoolean("settling", false),
                awaitingSettlement = o.optBoolean("awaiting_settlement", false),
                generating = o.optBoolean("generating", false),
                lastError = o.optString("last_error", ""),
            )
        }
    }
}

data class OfflineTurn(
    val id: String,
    val sessionId: String,
    val turnIndex: Int = 0,
    val role: String = "narrator",
    val content: String = "",
    val sceneTimeLabel: String = "",
    val worldMs: Long = 0L,
    val actions: List<OfflineActionOption> = emptyList(),
    val imageUrl: String = "",
    val imageSceneTags: String = "",
    val imageNsfw: Boolean = false,
    val createdAt: Long = 0L,
) {
    companion object {
        fun fromJson(o: JSONObject): OfflineTurn {
            val aArr = o.optJSONArray("actions")
            val acts = buildList {
                if (aArr != null) {
                    for (i in 0 until aArr.length()) {
                        aArr.optJSONObject(i)?.let { add(OfflineActionOption.fromJson(it)) }
                    }
                }
            }
            return OfflineTurn(
                id = o.optString("id"),
                sessionId = o.optString("session_id"),
                turnIndex = o.optInt("turn_index", 0),
                role = o.optString("role", "narrator"),
                content = o.optString("content", ""),
                sceneTimeLabel = o.optString("scene_time_label", ""),
                worldMs = o.optLong("world_ms", 0L),
                actions = acts,
                imageUrl = o.optString("image_url", ""),
                imageSceneTags = o.optString("image_scene_tags", ""),
                imageNsfw = o.optBoolean("image_nsfw", false),
                createdAt = o.optLong("created_at", 0L),
            )
        }
    }
}

data class OfflineSessionDetail(
    val session: OfflineSession,
    val turns: List<OfflineTurn> = emptyList(),
    val worldClock: WorldClock = WorldClock(),
    val generating: Boolean = false,
    val lastError: String = "",
    val streamingText: String = "",
    val streamingStatus: String = "",
    val continueCount: Int = 0,
)

data class OfflinePrefill(
    val charIds: List<String>,
    val location: String,
    val title: String = "",
    val openingPrompt: String = "",
    val timePreset: String = "night",
    val quickMode: Boolean = false,
    val multiDayMode: Boolean = false,
)

data class PureBeacon(
    val id: String,
    val characterId: String,
    val alias: String,
    val ward: String,
    val distanceKm: Double = 1.5,
    val availableWindow: String = "",
    val venuePref: String = "",
    val cravingText: String = "",
    val kinkTags: List<String> = emptyList(),
    val hardLimits: String = "",
    val vibeCategory: String = "微醺今夜",
    val sceneTags: String = "",
    val imageUrl: String = "",
    val matched: Boolean = false,
    val expiresLabel: String = "",
    val createdAt: Long = 0L,
    val charName: String = "",
    val charAge: Int = 23,
    val charOccupation: String = "",
    val charCup: String = "D",
    val charHeight: Int = 164,
    val charBwh: String = "",
    val charAvatar: String = "",
    val lineUnlocked: Boolean = false,
) {
    companion object {
        fun fromJson(o: JSONObject) = PureBeacon(
            id = o.optString("id"),
            characterId = o.optString("character_id"),
            alias = o.optString("alias", "匿名夜猫"),
            ward = o.optString("ward", "涩谷"),
            distanceKm = o.optDouble("distance_km", 1.5),
            availableWindow = o.optString("available_window", "今夜有空"),
            venuePref = o.optString("venue_pref", "周边酒店"),
            cravingText = o.optString("craving_text", ""),
            kinkTags = o.optJSONArray("kink_tags").toStringList(),
            hardLimits = o.optString("hard_limits", "需戴套 · 干净礼貌"),
            vibeCategory = o.optString("vibe_category", "微醺今夜"),
            sceneTags = o.optString("scene_tags", ""),
            imageUrl = o.optString("image_url", ""),
            matched = o.optBoolean("matched", false),
            expiresLabel = o.optString("expires_label", "02:15 后焚毁"),
            createdAt = o.optLong("created_at", 0L),
            charName = o.optString("char_name", ""),
            charAge = o.optInt("char_age", 23),
            charOccupation = o.optString("char_occupation", ""),
            charCup = o.optString("char_cup", "D"),
            charHeight = o.optInt("char_height", 164),
            charBwh = o.optString("char_bwh", ""),
            charAvatar = o.optString("char_avatar", ""),
            lineUnlocked = o.optBoolean("line_unlocked", false),
        )
    }
}

data class PureConnectResult(
    val character: CharacterProfile,
    val beacon: PureBeacon,
    val prefill: OfflinePrefill,
)

fun JSONArray?.toStringList(): List<String> {
    if (this == null) return emptyList()
    return buildList {
        for (i in 0 until length()) {
            val s = optString(i, "").trim()
            if (s.isNotEmpty()) add(s)
        }
    }
}


data class WorldAgentPreview(
    val tag: String,
    val label: String,
    val imageUrl: String,
    val error: String = "",
) {
    companion object {
        fun fromJson(o: JSONObject): WorldAgentPreview = WorldAgentPreview(
            tag = o.optString("tag", ""),
            label = o.optString("label", o.optString("tag", "")),
            imageUrl = o.optString("image_url", ""),
            error = o.optString("error", ""),
        )
    }
}

data class WorldAgentMessage(
    val id: String,
    val role: String,
    val content: String,
    val previews: List<WorldAgentPreview> = emptyList(),
    val blueprintJson: String = "",
    val createdAt: Long = 0L,
) {
    val blueprintObj: JSONObject?
        get() = if (blueprintJson.isBlank()) null else runCatching { JSONObject(blueprintJson) }.getOrNull()

    companion object {
        fun fromJson(o: JSONObject): WorldAgentMessage {
            val prevArr = o.optJSONArray("previews")
            val prevs = mutableListOf<WorldAgentPreview>()
            if (prevArr != null) {
                for (i in 0 until prevArr.length()) {
                    prevArr.optJSONObject(i)?.let { prevs.add(WorldAgentPreview.fromJson(it)) }
                }
            }
            val bpObj = o.optJSONObject("blueprint")
            return WorldAgentMessage(
                id = o.optString("id", ""),
                role = o.optString("role", "assistant"),
                content = o.optString("content", ""),
                previews = prevs,
                blueprintJson = bpObj?.toString() ?: "",
                createdAt = o.optLong("created_at", 0L),
            )
        }
    }
}

data class WorldAgentSessionSummary(
    val sessionId: String,
    val title: String,
    val preview: String = "",
    val messageCount: Int = 0,
    val createdAt: Long = 0L,
    val updatedAt: Long = 0L,
    val isActive: Boolean = false,
) {
    companion object {
        fun fromJson(o: JSONObject): WorldAgentSessionSummary = WorldAgentSessionSummary(
            sessionId = o.optString("session_id", ""),
            title = o.optString("title", "").ifBlank { "AI 编剧对话" },
            preview = o.optString("preview", ""),
            messageCount = o.optInt("message_count", 0),
            createdAt = o.optLong("created_at", 0L),
            updatedAt = o.optLong("updated_at", 0L),
            isActive = o.optBoolean("is_active", false),
        )
    }
}
