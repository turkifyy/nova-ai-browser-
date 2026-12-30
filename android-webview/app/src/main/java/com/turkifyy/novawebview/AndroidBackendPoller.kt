package com.turkifyy.novawebview

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean

internal class AndroidBackendPoller(
    private val activity: MainActivity,
    private val bridgeToken: String,
    private val baseUrl: String = "http://127.0.0.1:7788"
) {
    private val running = AtomicBoolean(false)

    @Volatile
    private var worker: Thread? = null

    @Volatile
    private var activeConnection: HttpURLConnection? = null

    private var connectionState = "unknown"

    private val allowedActions = setOf(
        "navigate",
        "observe",
        "get_page_info",
        "get_text",
        "find_elements",
        "get_element_properties",
        "select_option",
        "click",
        "type",
        "press",
        "scroll",
        "go_back",
        "go_forward",
        "reload"
    )

    fun start() {
        if (!running.compareAndSet(false, true)) return

        worker = Thread(
            { pollLoop() },
            "nova-android-backend-poller"
        ).apply {
            isDaemon = true
            start()
        }
    }

    fun stop() {
        running.set(false)
        activeConnection?.disconnect()
        worker?.interrupt()
        worker = null
    }

    private fun pollLoop() {
        var backoffMs = 1000L

        while (running.get()) {
            try {
                val response = request(
                    "GET",
                    "/api/android-bridge/next?wait=20",
                    null,
                    5000,
                    30000
                )

                setConnectionState(true)
                backoffMs = 1000L

                val command = response.optJSONObject("command") ?: continue
                val commandId = command.optString("id", "")

                if (commandId.isBlank()) continue

                val result = executeCommand(command)
                val payload = JSONObject()
                    .put("id", commandId)
                    .put("result", result)

                postCommandResultWithRetry(payload)
            } catch (_: Exception) {
                if (!running.get()) break

                setConnectionState(false)

                try {
                    Thread.sleep(backoffMs)
                } catch (_: InterruptedException) {
                    Thread.currentThread().interrupt()
                    break
                }

                backoffMs = minOf(backoffMs * 2, 15000L)
            }
        }
    }

    private fun executeCommand(command: JSONObject): JSONObject {
        val action = command.optString("action", "").lowercase()

        if (action !in allowedActions) {
            return JSONObject()
                .put("ok", false)
                .put("error", "Unsupported Android bridge action")
        }

        val args = command.optJSONObject("args") ?: JSONObject()
        val flattened = JSONObject().put("action", action)
        val keys = args.keys()

        while (keys.hasNext()) {
            val key = keys.next()
            if (key != "action" && key != "id") {
                flattened.put(key, args.get(key))
            }
        }

        return try {
            activity.dispatchBridgeCommand(flattened)
        } catch (_: Exception) {
            JSONObject()
                .put("ok", false)
                .put("error", "Android WebView command failed")
        }
    }

    @Synchronized
    private fun setConnectionState(connected: Boolean) {
        val nextState = if (connected) "connected" else "disconnected"

        if (connectionState == nextState) return
        connectionState = nextState

        activity.updateBridgeStatus(connected)
    }

    private class BackendHttpException(val statusCode: Int) :
        IOException("Backend request failed with HTTP $statusCode")

    private fun postCommandResultWithRetry(payload: JSONObject) {
        var lastError: IOException? = null
        val maxAttempts = 3

        for (attempt in 1..maxAttempts) {
            try {
                val response = request(
                    "POST",
                    "/api/android-bridge/result",
                    payload,
                    5000,
                    8000
                )
                if (!response.optBoolean("accepted", false)) {
                    throw IOException("Backend did not confirm command result acceptance")
                }
                return
            } catch (e: BackendHttpException) {
                val terminalClientError =
                    e.statusCode in 400..499 && e.statusCode != 408 && e.statusCode != 429
                if (terminalClientError) throw e
                lastError = e
            } catch (e: IOException) {
                lastError = e
            }

            if (attempt < maxAttempts) {
                try {
                    Thread.sleep(400L * attempt)
                } catch (e: InterruptedException) {
                    Thread.currentThread().interrupt()
                    throw IOException("Interrupted while retrying Android bridge result delivery", e)
                }
            }
        }

        throw lastError ?: IOException("Android bridge result delivery failed")
    }

    private fun request(
        method: String,
        path: String,
        body: JSONObject?,
        connectTimeoutMs: Int,
        readTimeoutMs: Int
    ): JSONObject {
        val connection = URL(baseUrl + path)
            .openConnection() as HttpURLConnection

        activeConnection = connection

        try {
            connection.requestMethod = method
            connection.connectTimeout = connectTimeoutMs
            connection.readTimeout = readTimeoutMs
            connection.useCaches = false
            connection.instanceFollowRedirects = false
            connection.setRequestProperty(
                "Authorization",
                "Bearer $bridgeToken"
            )
            connection.setRequestProperty("Accept", "application/json")

            if (body != null) {
                connection.doOutput = true
                connection.setRequestProperty(
                    "Content-Type",
                    "application/json; charset=utf-8"
                )
                connection.outputStream.use { output ->
                    output.write(body.toString().toByteArray(Charsets.UTF_8))
                }
            }

            val status = connection.responseCode
            val stream = if (status in 200..299) {
                connection.inputStream
            } else {
                connection.errorStream
            }

            val responseText = stream
                ?.bufferedReader(Charsets.UTF_8)
                ?.use { it.readText() }
                ?: ""

            if (status !in 200..299) {
                throw BackendHttpException(status)
            }

            return if (responseText.isBlank()) {
                JSONObject()
            } else {
                JSONObject(responseText)
            }
        } finally {
            connection.disconnect()
            if (activeConnection === connection) {
                activeConnection = null
            }
        }
    }
}
