package com.turkifyy.novawebview

import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import kotlin.concurrent.thread

internal class LocalBridgeServer(private val activity: MainActivity) {
    @Volatile private var running = false
    @Volatile private var serverSocket: ServerSocket? = null
    private var worker: Thread? = null

    fun start() {
        if (running) return
        running = true
        worker = thread(name = "nova-webview-bridge", isDaemon = true) {
            try {
                val server = ServerSocket()
                server.reuseAddress = true
                server.bind(InetSocketAddress(InetAddress.getByName("127.0.0.1"), MainActivity.BRIDGE_PORT))
                serverSocket = server
                activity.updateStatus("Bridge listening on 127.0.0.1:${MainActivity.BRIDGE_PORT}")
                while (running) {
                    val client = server.accept()
                    thread(name = "nova-bridge-request", isDaemon = true) { handle(client) }
                }
            } catch (e: Exception) {
                if (running) activity.updateStatus("Bridge error: ${e.message ?: e.javaClass.simpleName}")
            } finally {
                running = false
            }
        }
    }

    fun stop() {
        running = false
        try { serverSocket?.close() } catch (_: Exception) { }
        serverSocket = null
    }

    private fun handle(socket: Socket) {
        socket.use { client ->
            client.soTimeout = 20000
            val input = BufferedInputStream(client.getInputStream())
            val requestLine = readLine(input) ?: return
            val parts = requestLine.split(" ")
            if (parts.size < 2) return
            val method = parts[0].uppercase()
            val path = parts[1].substringBefore('?')
            val headers = linkedMapOf<String, String>()
            while (true) {
                val line = readLine(input) ?: break
                if (line.isEmpty()) break
                val i = line.indexOf(':')
                if (i > 0) headers[line.substring(0, i).trim().lowercase()] = line.substring(i + 1).trim()
            }
            val length = (headers["content-length"] ?: "0").toIntOrNull() ?: 0
            if (length < 0 || length > 1024 * 1024) {
                respond(client, 413, JSONObject().put("ok", false).put("error", "Request body too large"))
                return
            }
            val bodyBytes = ByteArray(length)
            var offset = 0
            while (offset < length) {
                val count = input.read(bodyBytes, offset, length - offset)
                if (count <= 0) break
                offset += count
            }
            if (offset != length) {
                respond(client, 400, JSONObject().put("ok", false).put("error", "Incomplete request body"))
                return
            }

            try {
                when {
                    method == "GET" && path == "/health" -> respond(client, 200, activity.bridgeHealth())
                    method == "POST" && path == "/v1/command" -> {
                        val auth = headers["authorization"] ?: ""
                        val provided = if (auth.startsWith("Bearer ")) auth.removePrefix("Bearer ").trim() else ""
                        if (!activity.bridgeTokenMatches(provided)) {
                            respond(client, 401, JSONObject().put("ok", false).put("error", "Invalid bridge token"))
                        } else {
                            val command = JSONObject(String(bodyBytes, Charsets.UTF_8))
                            val result = activity.dispatchBridgeCommand(command)
                            val status = if (result.optBoolean("ok", true)) 200 else 400
                            respond(client, status, result)
                        }
                    }
                    else -> respond(client, 404, JSONObject().put("ok", false).put("error", "Not found"))
                }
            } catch (e: Exception) {
                respond(client, 400, JSONObject().put("ok", false).put("error", e.message ?: "Invalid request"))
            }
        }
    }

    private fun readLine(input: InputStream): String? {
        val out = ByteArrayOutputStream()
        var previous = -1
        while (true) {
            val next = input.read()
            if (next == -1) return if (out.size() > 0) out.toString(Charsets.US_ASCII.name()) else null
            if (previous == 13 && next == 10) {
                val bytes = out.toByteArray()
                return String(bytes, 0, maxOf(0, bytes.size - 1), Charsets.US_ASCII)
            }
            out.write(next)
            previous = next
            if (out.size() > 8192) return null
        }
    }

    private fun respond(socket: Socket, status: Int, json: JSONObject) {
        val reason = when (status) {
            200 -> "OK"
            400 -> "Bad Request"
            401 -> "Unauthorized"
            404 -> "Not Found"
            413 -> "Payload Too Large"
            else -> "Error"
        }
        val bytes = json.toString().toByteArray(Charsets.UTF_8)
        val head = "HTTP/1.1 $status $reason\r\n" +
            "Content-Type: application/json; charset=utf-8\r\n" +
            "Content-Length: ${bytes.size}\r\n" +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n\r\n"
        val output = socket.getOutputStream()
        output.write(head.toByteArray(Charsets.US_ASCII))
        output.write(bytes)
        output.flush()
    }
}
