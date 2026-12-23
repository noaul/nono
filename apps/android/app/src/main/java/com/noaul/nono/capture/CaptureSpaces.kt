package com.noaul.nono.capture

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI

data class CaptureSpace(val id: Int, val name: String, val slug: String, val isDefault: Boolean)

/** Fetches the spaces for the WebView's current browser session from its own origin. */
fun loadCaptureSpaces(origin: String, cookie: String): List<CaptureSpace> {
    val connection = URI(origin).resolve("/api/admin/spaces").toURL().openConnection() as HttpURLConnection
    try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 10_000
        connection.readTimeout = 10_000
        connection.setRequestProperty("Accept", "application/json")
        connection.setRequestProperty("Cookie", cookie)
        if (connection.responseCode != 200) throw IOException("Unable to load capture spaces")
        val body = connection.inputStream.bufferedReader(Charsets.UTF_8).use { reader ->
            val chars = CharArray(512 * 1024 + 1)
            var length = 0
            while (length < chars.size) {
                val read = reader.read(chars, length, chars.size - length)
                if (read == -1) break
                length += read
            }
            if (length == chars.size) throw IOException("Capture spaces response is too large")
            String(chars, 0, length)
        }
        return parseCaptureSpaces(body)
    } finally {
        connection.disconnect()
    }
}

internal fun parseCaptureSpaces(body: String): List<CaptureSpace> {
    val payload = JSONObject(body)
    check(payload.getInt("code") == 0)
    val items = payload.getJSONObject("data").getJSONArray("items")
    return (0 until items.length()).mapNotNull { index ->
        val item = items.getJSONObject(index)
        if (item.getBoolean("archived")) return@mapNotNull null
        val id = item.getInt("id")
        check(id > 0)
        CaptureSpace(id, item.getString("name"), item.getString("slug"), item.getBoolean("isDefault"))
    }
}
