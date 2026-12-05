package com.turkifyy.novawebview

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener
import java.security.SecureRandom
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class MainActivity : Activity() {
    private lateinit var consoleWebView: WebView
    private lateinit var browserWebView: WebView
    private lateinit var contentFrame: FrameLayout
    private lateinit var statusView: TextView
    private lateinit var addressInput: EditText
    private lateinit var bridgeToken: String
    private lateinit var bridgeServer: LocalBridgeServer
    private var showingBrowser = false
    private var webViewsAttached = false
    private val navigationLock = Any()
    private var pageLoadLatch: CountDownLatch? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        bridgeToken = loadOrCreateBridgeToken()
        createWebViews()
        createLayout()
        bridgeServer = LocalBridgeServer(this)
        bridgeServer.start()
        showConsole()
        consoleWebView.loadUrl(CONSOLE_URL)
        updateStatus("Bridge starting on 127.0.0.1:$BRIDGE_PORT")
    }

    private fun loadOrCreateBridgeToken(): String {
        val prefs = getSharedPreferences("nova_bridge", Context.MODE_PRIVATE)
        val existing = prefs.getString("token", null)
        if (!existing.isNullOrBlank()) return existing
        val bytes = ByteArray(32)
        SecureRandom().nextBytes(bytes)
        val token = bytes.joinToString("") { "%02x".format(it) }
        prefs.edit().putString("token", token).apply()
        return token
    }

    private fun createWebViews() {
        consoleWebView = buildWebView()
        browserWebView = buildWebView()
        consoleWebView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                updateStatus("NOVA Console: ${url ?: "loaded"}")
            }
        }
        browserWebView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                signalNavigationComplete()
                runOnUiThread {
                    addressInput.setText(url ?: "")
                    updateStatus("Browser ready: ${url ?: "about:blank"}")
                }
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: android.webkit.WebResourceError?
            ) {
                if (request?.isForMainFrame == true) signalNavigationComplete()
            }

            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val uri = request?.url ?: return false
                return uri.scheme !in listOf("http", "https")
            }
        }
        browserWebView.webChromeClient = WebChromeClient()
    }

    private fun buildWebView(): WebView {
        return WebView(this).apply {
            setBackgroundColor(Color.WHITE)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.loadsImagesAutomatically = true
            settings.javaScriptCanOpenWindowsAutomatically = false
            settings.setSupportMultipleWindows(false)
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            settings.cacheMode = android.webkit.WebSettings.LOAD_DEFAULT
            isVerticalScrollBarEnabled = true
            isHorizontalScrollBarEnabled = false
        }
    }

    private fun createLayout() {
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.rgb(10, 15, 25))
        }

        val top = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(6), dp(8), dp(6))
            setBackgroundColor(Color.rgb(18, 28, 45))
        }
        val brand = TextView(this).apply {
            text = "NOVA"
            setTextColor(Color.WHITE)
            textSize = 18f
            setPadding(dp(4), 0, dp(8), 0)
        }
        top.addView(brand, LinearLayout.LayoutParams(0, dp(44), 1f))
        top.addView(makeButton("Console") { showConsole() })
        top.addView(makeButton("Browser") { showBrowser() })
        top.addView(makeButton("Back") { if (browserWebView.canGoBack()) browserWebView.goBack() })
        top.addView(makeButton("Reload") {
            if (showingBrowser) browserWebView.reload() else consoleWebView.reload()
        })
        root.addView(top, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(56)))

        val pairPanel = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(dp(10), dp(6), dp(10), dp(6))
            setBackgroundColor(Color.rgb(22, 34, 52))
        }
        val pairTitle = TextView(this).apply {
            text = "One-time pairing: copy this bridge token into backend/.env"
            setTextColor(Color.rgb(195, 210, 230))
            textSize = 11f
        }
        pairPanel.addView(pairTitle)
        val tokenRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val tokenView = TextView(this).apply {
            text = bridgeToken
            setTextColor(Color.WHITE)
            textSize = 10f
            typeface = android.graphics.Typeface.MONOSPACE
            maxLines = 2
            setTextIsSelectable(true)
        }
        tokenRow.addView(tokenView, LinearLayout.LayoutParams(0, dp(36), 1f))
        tokenRow.addView(makeButton("Copy") {
            val clipboard = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            clipboard.setPrimaryClip(ClipData.newPlainText("NOVA WebView bridge token", bridgeToken))
            Toast.makeText(this, "Bridge token copied", Toast.LENGTH_SHORT).show()
        })
        pairPanel.addView(tokenRow)
        root.addView(pairPanel, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(82)))

        val addressRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(8), dp(4), dp(8), dp(4))
            setBackgroundColor(Color.rgb(14, 21, 34))
        }
        addressInput = EditText(this).apply {
            hint = "https://example.com"
            setSingleLine(true)
            textSize = 13f
            setTextColor(Color.WHITE)
            setHintTextColor(Color.GRAY)
            setPadding(dp(10), 0, dp(10), 0)
            setBackgroundColor(Color.rgb(32, 43, 59))
        }
        addressRow.addView(addressInput, LinearLayout.LayoutParams(0, dp(42), 1f))
        addressRow.addView(makeButton("Go") { navigateFromAddressBar() })
        root.addView(addressRow, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(50)))

        statusView = TextView(this).apply {
            text = "Starting..."
            setTextColor(Color.rgb(125, 190, 245))
            textSize = 11f
            setPadding(dp(10), dp(3), dp(10), dp(3))
        }
        root.addView(statusView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(26)))

        contentFrame = FrameLayout(this)
        root.addView(contentFrame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        setContentView(root)
    }

    private fun makeButton(label: String, action: () -> Unit): Button {
        return Button(this).apply {
            text = label
            textSize = 10f
            isAllCaps = false
            setPadding(dp(7), 0, dp(7), 0)
            setOnClickListener { action() }
        }
    }

    private fun attachWebViewsOnce() {
        if (webViewsAttached) return
        contentFrame.addView(consoleWebView, FrameLayout.LayoutParams(-1, -1))
        contentFrame.addView(browserWebView, FrameLayout.LayoutParams(-1, -1))
        browserWebView.visibility = View.INVISIBLE
        webViewsAttached = true
    }

    private fun showConsole() {
        attachWebViewsOnce()
        showingBrowser = false
        consoleWebView.visibility = View.VISIBLE
        browserWebView.visibility = View.INVISIBLE
        window.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        updateStatus("NOVA Console")
    }

    private fun showBrowser() {
        attachWebViewsOnce()
        showingBrowser = true
        consoleWebView.visibility = View.INVISIBLE
        browserWebView.visibility = View.VISIBLE
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
        updateStatus("NOVA Internal Browser")
    }

    private fun navigateFromAddressBar() {
        val raw = addressInput.text.toString().trim()
        if (raw.isBlank()) return
        val value = if (raw.startsWith("http://") || raw.startsWith("https://")) raw else "https://$raw"
        try {
            val uri = android.net.Uri.parse(value)
            if (uri.scheme !in listOf("http", "https") || uri.host.isNullOrBlank()) {
                Toast.makeText(this, "Only HTTP and HTTPS URLs are allowed", Toast.LENGTH_SHORT).show()
                return
            }
            showBrowser()
            browserWebView.loadUrl(value)
        } catch (_: Exception) {
            Toast.makeText(this, "Invalid URL", Toast.LENGTH_SHORT).show()
        }
    }

    internal fun bridgeHealth(): JSONObject {
        return JSONObject()
            .put("ok", true)
            .put("service", "nova-android-webview")
            .put("protocol", 1)
            .put("ready", true)
            .put("screenshots_disabled", true)
            .put("recordings_disabled", true)
    }

    internal fun bridgeTokenMatches(provided: String): Boolean {
        return try {
            java.security.MessageDigest.isEqual(
                bridgeToken.toByteArray(Charsets.UTF_8),
                provided.toByteArray(Charsets.UTF_8)
            )
        } catch (_: Exception) {
            false
        }
    }

    internal fun dispatchBridgeCommand(command: JSONObject): JSONObject {
        val action = command.optString("action", "").lowercase()
        return when (action) {
            "navigate" -> {
                val url = command.optString("url", "").trim()
                val uri = android.net.Uri.parse(url)
                if (uri.scheme !in listOf("http", "https") || uri.host.isNullOrBlank()) {
                    JSONObject().put("ok", false).put("error", "Only valid HTTP/HTTPS URLs are allowed")
                } else {
                    val latch = CountDownLatch(1)
                    synchronized(navigationLock) { pageLoadLatch = latch }
                    runOnUiThread {
                        showBrowser()
                        browserWebView.loadUrl(url)
                    }
                    val loaded = latch.await(15, TimeUnit.SECONDS)
                    synchronized(navigationLock) { if (pageLoadLatch === latch) pageLoadLatch = null }
                    JSONObject().put("ok", true).put("url", url).put("loaded", loaded)
                }
            }
            "observe" -> evaluateJson(OBSERVE_SCRIPT)
            "get_page_info" -> evaluateJson(PAGE_INFO_SCRIPT)
            "get_text" -> {
                val selector = command.optString("selector", "body")
                evaluateJson("""(() => { try { const e=document.querySelector(${JSONObject.quote(selector)}); return JSON.stringify({ok:!!e,text:e?(e.innerText||e.textContent||'').slice(0,12000):'',error:e?null:'Element not found'}); } catch(e) { return JSON.stringify({ok:false,error:String(e)}); } })()""")
            }
            "find_elements" -> {
                val selector = command.optString("selector", "*")
                evaluateJson("""(() => { try { const es=[...document.querySelectorAll(${JSONObject.quote(selector)})].slice(0,40); return JSON.stringify({ok:true,count:es.length,elements:es.map(e=>({tag:e.tagName.toLowerCase(),text:(e.innerText||e.textContent||'').trim().slice(0,220),href:e.href||'',type:e.type||'',placeholder:e.placeholder||'',selector:(()=>{if(e.id)return '#'+CSS.escape(e.id);let p=e, a=[];while(p&&p.nodeType===1&&p!==document.documentElement){let s=p.tagName.toLowerCase(),par=p.parentElement;if(par){let ss=[...par.children].filter(x=>x.tagName===p.tagName);if(ss.length>1)s+=':nth-of-type('+(ss.indexOf(p)+1)+')';}a.unshift(s);p=par;}return a.join(' > ');})()}))}); } catch(e) { return JSON.stringify({ok:false,error:String(e)}); } })()""")
            }
            "click" -> {
                val selector = command.optString("selector", "")
                evaluateJson("""(() => { try { const e=document.querySelector(${JSONObject.quote(selector)}); if(!e)return JSON.stringify({ok:false,error:'Element not found'}); e.scrollIntoView({block:'center',behavior:'instant'}); e.click(); return JSON.stringify({ok:true,tag:e.tagName.toLowerCase(),text:(e.innerText||e.textContent||'').trim().slice(0,300)}); } catch(e) { return JSON.stringify({ok:false,error:String(e)}); } })()""")
            }
            "type" -> {
                val selector = command.optString("selector", "")
                val text = command.optString("text", "")
                val clear = command.optBoolean("clear", true)
                evaluateJson("""(() => { try { const e=document.querySelector(${JSONObject.quote(selector)}); if(!e)return JSON.stringify({ok:false,error:'Element not found'}); e.focus(); const add=${JSONObject.quote(text)}; if(e.isContentEditable){e.textContent=${if (clear) "" else "(e.innerText||'')+"}add;}else{const proto=e instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:(e instanceof HTMLSelectElement?HTMLSelectElement.prototype:HTMLInputElement.prototype);const d=Object.getOwnPropertyDescriptor(proto,'value');const old=e.value||'';const v=${if (clear) "add" else "old+add"};if(d&&d.set)d.set.call(e,v);else e.value=v;} e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));return JSON.stringify({ok:true,tag:e.tagName.toLowerCase(),length:(e.value||e.innerText||'').length}); } catch(e) { return JSON.stringify({ok:false,error:String(e)}); } })()""")
            }
            "press" -> {
                val selector = command.optString("selector", "")
                val key = command.optString("key", "Enter")
                evaluateJson("""(() => { try { const e=${if (selector.isBlank()) "document.activeElement" else "document.querySelector(${JSONObject.quote(selector)})"}; if(!e)return JSON.stringify({ok:false,error:'Element not found'}); e.focus(); const k=${JSONObject.quote(key)}; const code=k==='Enter'?'Enter':k==='Tab'?'Tab':k==='Escape'?'Escape':k; for(const t of ['keydown','keypress','keyup']) e.dispatchEvent(new KeyboardEvent(t,{key:k,code,bubbles:true,cancelable:true})); if(k==='Enter' && e.form && typeof e.form.requestSubmit==='function') e.form.requestSubmit(); return JSON.stringify({ok:true,key:k}); } catch(e) { return JSON.stringify({ok:false,error:String(e)}); } })()""")
            }
            "scroll" -> {
                val direction = if (command.optString("direction", "down") == "up") "up" else "down"
                val amount = command.optInt("amount", 600).coerceIn(100, 1600) * if (direction == "up") -1 else 1
                evaluateJson("""(() => { window.scrollBy({top:$amount,behavior:'instant'}); return JSON.stringify({ok:true,scrollY:window.scrollY}); })()""")
            }
            "go_back" -> {
                runOnUiThread { if (browserWebView.canGoBack()) browserWebView.goBack() }
                JSONObject().put("ok", true)
            }
            "go_forward" -> {
                runOnUiThread { if (browserWebView.canGoForward()) browserWebView.goForward() }
                JSONObject().put("ok", true)
            }
            "reload" -> {
                runOnUiThread { browserWebView.reload() }
                JSONObject().put("ok", true)
            }
            else -> JSONObject().put("ok", false).put("error", "Unsupported browser action: $action")
        }
    }

    private fun signalNavigationComplete() {
        synchronized(navigationLock) {
            pageLoadLatch?.countDown()
            pageLoadLatch = null
        }
    }

    private fun evaluateJson(script: String): JSONObject {
        val latch = CountDownLatch(1)
        var raw: String? = null
        runOnUiThread {
            try {
                browserWebView.evaluateJavascript(script) { value ->
                    raw = value
                    latch.countDown()
                }
            } catch (_: Exception) {
                latch.countDown()
            }
        }
        if (!latch.await(12, TimeUnit.SECONDS)) {
            return JSONObject().put("ok", false).put("error", "WebView JavaScript evaluation timed out")
        }
        return try {
            val parsed = JSONTokener(raw ?: "null").nextValue()
            when (parsed) {
                is JSONObject -> parsed
                is String -> JSONObject(parsed)
                else -> JSONObject().put("ok", false).put("error", "No JSON result from page")
            }
        } catch (e: JSONException) {
            JSONObject().put("ok", false).put("error", "Could not parse page result: ${e.message}")
        }
    }

    internal fun updateStatus(message: String) {
        runOnUiThread { if (::statusView.isInitialized) statusView.text = message.take(240) }
    }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    override fun onBackPressed() {
        if (showingBrowser && browserWebView.canGoBack()) {
            browserWebView.goBack()
        } else if (showingBrowser) {
            showConsole()
        } else {
            super.onBackPressed()
        }
    }

    override fun onDestroy() {
        if (::bridgeServer.isInitialized) bridgeServer.stop()
        if (::consoleWebView.isInitialized) consoleWebView.destroy()
        if (::browserWebView.isInitialized) browserWebView.destroy()
        super.onDestroy()
    }

    companion object {
        const val BRIDGE_PORT = 17878
        const val CONSOLE_URL = "http://127.0.0.1:3000/"

        private const val OBSERVE_SCRIPT = """(() => { try { const visible=e=>{const s=getComputedStyle(e);return s.display!=='none'&&s.visibility!=='hidden'&&e.getClientRects().length>0;}; const path=e=>{if(e.id)return '#'+CSS.escape(e.id);let p=e,a=[];while(p&&p.nodeType===1&&p!==document.documentElement){let s=p.tagName.toLowerCase(),par=p.parentElement;if(par){let ss=[...par.children].filter(x=>x.tagName===p.tagName);if(ss.length>1)s+=':nth-of-type('+(ss.indexOf(p)+1)+')';}a.unshift(s);p=par;}return a.join(' > ');}; const es=[...document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[onclick],[contenteditable=true]')].filter(visible).slice(0,80).map(e=>({selector:path(e),tag:e.tagName.toLowerCase(),text:(e.innerText||e.textContent||'').trim().replace(/\s+/g,' ').slice(0,180),href:e.href||'',type:e.type||'',placeholder:e.placeholder||'',ariaLabel:e.getAttribute('aria-label')||'',value:e.value||''})); return JSON.stringify({ok:true,url:location.href,title:document.title,readyState:document.readyState,text:(document.body?.innerText||'').slice(0,12000),elements:es}); } catch(e) { return JSON.stringify({ok:false,error:String(e)}); } })()"""
        private const val PAGE_INFO_SCRIPT = """(() => JSON.stringify({ok:true,url:location.href,title:document.title,readyState:document.readyState}))()"""
    }
}
