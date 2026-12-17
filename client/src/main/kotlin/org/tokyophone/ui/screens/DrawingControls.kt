package org.tokyophone.ui.screens

import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import org.tokyophone.data.ApiClient
import org.tokyophone.model.AppSettings
import org.tokyophone.model.NaiAccountInfo
import org.tokyophone.model.DrawingModel
import org.tokyophone.model.DrawingParameters

private val DrawingModel.title: String get() = id.uppercase()

internal fun DrawingParameters.v45Description(): String = listOfNotNull(
    "V4.5 Full",
    v45Steps?.let { "$it 步" },
    v45Scale?.let { "CFG $it" },
    v45Rescale?.let { "Rescale $it" },
).joinToString(" · ")

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun DrawingControls(settings: AppSettings, canSwitchModel: Boolean, onChange: (AppSettings) -> Unit) {
    val model = settings.naiModel
    val prompts = settings.activePrompts
    val default = settings.defaults[model]
    val params = settings.drawingParameters

    if (canSwitchModel) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            DrawingModel.entries.forEach { choice ->
                IosPillButton("${choice.title} Full", model == choice) {
                    onChange(settings.copy(naiModel = choice))
                }
            }
        }
    }
    if (model == DrawingModel.V45) {
        Text(params.v45Description(), color = SetSub, fontSize = 13.sp)
    } else {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf(
                Triple("medium", "常规", params.mediumSteps),
                Triple("high", "高精度", params.highSteps),
            ).forEach { (id, title, steps) ->
                val label = if (steps != null) "$title · $steps 步" else title
                IosPillButton(label, settings.naiEffort == id) {
                    onChange(settings.copy(naiEffort = id))
                }
            }
        }
    }

    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
        Text("自动叠加画风前缀", color = Color.White, fontSize = 14.sp, modifier = Modifier.weight(1f))
        Switch(
            checked = settings.naiUseStyle,
            onCheckedChange = { onChange(settings.copy(naiUseStyle = it)) },
            colors = SwitchDefaults.colors(checkedTrackColor = SetGreen, checkedThumbColor = Color.White),
        )
    }
    IosInput("${model.title} 画师串（画风前缀）", prompts.style, minLines = 3) {
        onChange(settings.withActivePrompts(prompts.copy(style = it)))
    }
    IosInput("${model.title} 负面词 (negative_prompt)", prompts.negative, minLines = 3) {
        onChange(settings.withActivePrompts(prompts.copy(negative = it)))
    }
    if (default != null && prompts != default) {
        TextButton(onClick = { onChange(settings.withActivePrompts(default)) }) {
            Text("恢复 ${model.title} 默认串", color = SetBlue, fontWeight = FontWeight.Medium)
        }
    }
}

// Keep this request scoped to the drawing page: the server checks an external subscription.
@Composable
internal fun DrawingAccount(api: ApiClient) {
    var refresh by remember(api) { mutableIntStateOf(0) }
    val result by produceState<Result<NaiAccountInfo>?>(null, api, refresh) {
        value = null
        value = try {
            Result.success(api.getNaiAccount())
        } catch (e: CancellationException) {
            throw e
        } catch (e: Exception) {
            Result.failure(e)
        }
    }
    val info = result?.getOrNull()
    Row(
        Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(
            "NovelAI ${info?.tierName.orEmpty()}".trimEnd(),
            modifier = Modifier.weight(1f),
            color = if (info?.active == true) SetGreen else Color.White,
            fontSize = 14.sp, fontWeight = FontWeight.SemiBold,
            maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        Text(
            when {
                info != null -> "Anlas ${info.anlasTotal}"
                result == null -> "正在查询余额"
                else -> "余额暂不可用"
            },
            color = SetSub, fontSize = 13.sp,
        )
        IconButton(enabled = result != null, onClick = { refresh++ }) {
            Icon(Icons.Default.Refresh, contentDescription = "刷新余额", tint = SetBlue, modifier = Modifier.size(18.dp))
        }
    }
    if (info != null && info.energyPercent >= 0) {
        val pct = info.energyPercent.coerceAtMost(100)
        val barColor = when {
            info.energyIsNegative || pct < 20 -> SetRed
            pct < 50 -> Color(0xFFFF9F0A)
            else -> SetGreen
        }
        Text(
            buildString {
                append("能量 ")
                if (info.energyIsNegative) append("-")
                append("$pct%")
                if (info.energyPurchasedPercent > 0) append(" (+${info.energyPurchasedPercent}%)")
                val minutes = info.energyNextSec / 60
                when {
                    pct == 100 && !info.energyIsNegative -> append(" · 已满")
                    minutes >= 60 -> append(" · ${minutes / 60} 小时 ${minutes % 60} 分钟后 +1%")
                    minutes > 0 -> append(" · $minutes 分钟后 +1%")
                    info.energyNextSec > 0 -> append(" · 不到 1 分钟后 +1%")
                }
            },
            color = barColor, fontSize = 13.sp, fontWeight = FontWeight.Medium,
        )
        LinearProgressIndicator(
            progress = { pct / 100f }, color = barColor, trackColor = SetSep,
            modifier = Modifier.fillMaxWidth().height(6.dp),
        )
    }
    HorizontalDivider(color = SetSep, thickness = 0.6.dp)
}
