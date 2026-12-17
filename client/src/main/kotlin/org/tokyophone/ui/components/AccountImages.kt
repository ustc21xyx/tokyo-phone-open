package org.tokyophone.ui.components

import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import coil3.ImageLoader
import coil3.compose.AsyncImage as CoilImage

internal val LocalTokyoImageLoader = staticCompositionLocalOf<ImageLoader?> { null }

@Composable
fun AsyncImage(
    model: Any?,
    contentDescription: String?,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Fit,
) {
    val loader = LocalTokyoImageLoader.current
    if (loader == null) {
        CoilImage(model = model, contentDescription = contentDescription, modifier = modifier, contentScale = contentScale)
    } else {
        CoilImage(model = model, contentDescription = contentDescription, imageLoader = loader,
            modifier = modifier, contentScale = contentScale)
    }
}
