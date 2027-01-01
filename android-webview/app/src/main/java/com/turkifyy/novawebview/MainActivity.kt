package com.turkifyy.novawebview

import android.app.Activity
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.graphics.Color
import android.os.Bundle
import android.os.SystemClock
import android.view.Gravity
import android.view.KeyEvent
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
    private lateinit var bridgeStatusView: TextView
    private lateinit var addressInput: EditText
    private lateinit var bridgeToken: String
    private lateinit var bridgeServer: LocalBridgeServer
    private lateinit var backendPoller: AndroidBackendPoller
    private var showingBrowser = false
    private var webViewsAttached = false
    private class NavigationWaiter {
        val latch = CountDownLatch(1)
        @Volatile var error: String? = null
    }

    private val navigationLock = Any()
    private var pageLoadWaiter: NavigationWaiter? = null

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
        backendPoller = AndroidBackendPoller(this, bridgeToken)
        backendPoller.start()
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
                if (request?.isForMainFrame == true) {
                    signalNavigationComplete(error?.description?.toString() ?: "Main-frame page load failed")
                }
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

        bridgeStatusView = TextView(this).apply {
            text = "Android backend bridge connecting..."
            setTextColor(Color.rgb(255, 190, 90))
            textSize = 11f
            setPadding(dp(10), dp(3), dp(10), dp(3))
        }
        root.addView(bridgeStatusView, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(24)))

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
                    val waiter = NavigationWaiter()
                    synchronized(navigationLock) { pageLoadWaiter = waiter }
                    runOnUiThread {
                        showBrowser()
                        browserWebView.loadUrl(url)
                    }
                    val loaded = waiter.latch.await(15, TimeUnit.SECONDS)
                    synchronized(navigationLock) {
                        if (pageLoadWaiter === waiter) pageLoadWaiter = null
                    }
                    JSONObject().put("ok", true).put("url", url).put("loaded", loaded)
                }
            }
            "inspect_dom" -> evaluateJson(INSPECT_DOM_SCRIPT)
            "observe" -> evaluateJson(OBSERVE_SCRIPT)
            "get_page_info" -> evaluateJson(PAGE_INFO_SCRIPT)
            "get_text" -> {
                val selector = command.optString("selector", "body")
                evaluateJson("""(() => { try { const e=document.querySelector(${JSONObject.quote(selector)}); const isSensitive=element=>{
                    const fieldSelector="input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]";
                    const field=element&&element.closest?(element.matches&&element.matches(fieldSelector)?element:element.closest(fieldSelector)):null;
                    if(!field)return false;
                    if(field.tagName==="TEXTAREA"||field.isContentEditable||field.getAttribute("role")==="textbox"||String(field.type||"").toLowerCase()==="password")return true;
                    const identity=[field.name||"",field.id||"",field.getAttribute("name")||"",field.getAttribute("id")||"",field.getAttribute("placeholder")||"",field.getAttribute("aria-label")||"",field.getAttribute("autocomplete")||""].join(" ").toLowerCase();
                    return /(password|passwd|token|secret|auth|session|credential|signature|csrf|api[_-]?key|cc[_-]?(number|exp|csc)|card[_-]?(number|no)|cvv|cvc|security[_-]?code|social[_-]?security|ssn|bank[_-]?account|account[_-]?number|routing[_-]?number|one[_-]?time[_-]?code|otp|passport|national[_-]?id|tax[_-]?id|iban|swift[_-]?code|bic|date[_-]?of[_-]?birth|birth[_-]?date|dob|transaction[_-]?amount)/i.test(identity);
                }; const safeText=root=>{if(isSensitive(root))return '[REDACTED]';const clone=root.cloneNode(true);clone.querySelectorAll('*').forEach(n=>{if(isSensitive(n)&&n.parentNode)n.replaceWith(document.createTextNode('[REDACTED]'));});return (clone.innerText||clone.textContent||'').slice(0,12000);}; return JSON.stringify({ok:!!e,text:e?safeText(e):'',error:e?null:'Element not found'}); } catch(e) { return JSON.stringify({ok:false,error:String(e)}); } })()""")
            }
            "find_elements" -> {
                val selector = command.optString("selector", "*")
                evaluateJson("""(() => { try { const isSensitive=element=>{
                    const fieldSelector="input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]";
                    const field=element&&element.closest?(element.matches&&element.matches(fieldSelector)?element:element.closest(fieldSelector)):null;
                    if(!field)return false;
                    if(field.tagName==="TEXTAREA"||field.isContentEditable||field.getAttribute("role")==="textbox"||String(field.type||"").toLowerCase()==="password")return true;
                    const identity=[field.name||"",field.id||"",field.getAttribute("name")||"",field.getAttribute("id")||"",field.getAttribute("placeholder")||"",field.getAttribute("aria-label")||"",field.getAttribute("autocomplete")||""].join(" ").toLowerCase();
                    return /(password|passwd|token|secret|auth|session|credential|signature|csrf|api[_-]?key|cc[_-]?(number|exp|csc)|card[_-]?(number|no)|cvv|cvc|security[_-]?code|social[_-]?security|ssn|bank[_-]?account|account[_-]?number|routing[_-]?number|one[_-]?time[_-]?code|otp|passport|national[_-]?id|tax[_-]?id|iban|swift[_-]?code|bic|date[_-]?of[_-]?birth|birth[_-]?date|dob|transaction[_-]?amount)/i.test(identity);
                }; const safeText=root=>{if(isSensitive(root))return '[REDACTED]';const clone=root.cloneNode(true);clone.querySelectorAll('*').forEach(n=>{if(isSensitive(n)&&n.parentNode)n.replaceWith(document.createTextNode('[REDACTED]'));});return (clone.innerText||clone.textContent||'').trim();}; const es=[...document.querySelectorAll(${JSONObject.quote(selector)})].slice(0,40); return JSON.stringify({ok:true,count:es.length,elements:es.map(e=>({tag:e.tagName.toLowerCase(),text:safeText(e).slice(0,220),href:e.href||'',type:e.type||'',placeholder:e.placeholder||'',selector:(()=>{if(e.id)return '#'+CSS.escape(e.id);let p=e, a=[];while(p&&p.nodeType===1&&p!==document.documentElement){let s=p.tagName.toLowerCase(),par=p.parentElement;if(par){let ss=[...par.children].filter(x=>x.tagName===p.tagName);if(ss.length>1)s+=':nth-of-type('+(ss.indexOf(p)+1)+')';}a.unshift(s);p=par;}return a.join(' > ');})()}))}); } catch(e) { return JSON.stringify({ok:false,error:String(e)}); } })()""")
            }
            "get_element_properties" -> {
                val selector = command.optString("selector", "").trim()

                if (selector.isBlank() || selector.length > 1000) {
                    JSONObject()
                        .put("ok", false)
                        .put("error", "A non-empty CSS selector up to 1000 characters is required")
                } else {
                    evaluateJson("""(() => {
                        try {
                            const selector = ${JSONObject.quote(selector)};
                            const element = document.querySelector(selector);

                            if (!element) {
                                return JSON.stringify({
                                    ok: false,
                                    selector,
                                    error: "Element not found"
                                });
                            }

const isSensitive=element=>{
                    const fieldSelector="input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]";
                    const field=element&&element.closest?(element.matches&&element.matches(fieldSelector)?element:element.closest(fieldSelector)):null;
                    if(!field)return false;
                    if(field.tagName==="TEXTAREA"||field.isContentEditable||field.getAttribute("role")==="textbox"||String(field.type||"").toLowerCase()==="password")return true;
                    const identity=[field.name||"",field.id||"",field.getAttribute("name")||"",field.getAttribute("id")||"",field.getAttribute("placeholder")||"",field.getAttribute("aria-label")||"",field.getAttribute("autocomplete")||""].join(" ").toLowerCase();
                    return /(password|passwd|token|secret|auth|session|credential|signature|csrf|api[_-]?key|cc[_-]?(number|exp|csc)|card[_-]?(number|no)|cvv|cvc|security[_-]?code|social[_-]?security|ssn|bank[_-]?account|account[_-]?number|routing[_-]?number|one[_-]?time[_-]?code|otp|passport|national[_-]?id|tax[_-]?id|iban|swift[_-]?code|bic|date[_-]?of[_-]?birth|birth[_-]?date|dob|transaction[_-]?amount)/i.test(identity);
                };
                            const keys = [
                                "tagName", "id", "name", "type", "value",
                                "checked", "selected", "disabled", "readOnly",
                                "required", "multiple", "href", "placeholder"
                            ];

                            const properties = {};
                            const available = [];

                            for (const key of keys) {
                                if (key in element) {
                                    available.push(key);
                                    const value = element[key];

                                    const sensitiveValue = isSensitive(element);

                                    properties[key] =
                                        key === "value" && sensitiveValue ? "[REDACTED]" :
                                        typeof value === "string" ? value.slice(0, 2000) :
                                        (typeof value === "number" ||
                                         typeof value === "boolean" ||
                                         value === null) ? value : String(value);
                                }
                            }

                            return JSON.stringify({
                                ok: true,
                                selector,
                                tag: element.tagName.toLowerCase(),
                                properties,
                                available
                            });
                        } catch (error) {
                            return JSON.stringify({
                                ok: false,
                                error: String(error)
                            });
                        }
                    })()""")
                }
            }
            "select_option" -> {
                val selector = command.optString("selector", "").trim()
                val rawValues = command.optJSONArray("values")
                val values = mutableListOf<String>()
                var invalid = selector.isBlank() || selector.length > 1000 ||
                    rawValues == null || rawValues.length() !in 1..100

                if (rawValues != null) {
                    for (i in 0 until rawValues.length()) {
                        val item = rawValues.opt(i)
                        if (item !is String || item.length > 2000) {
                            invalid = true
                        } else {
                            values.add(item)
                        }
                    }
                }

                if (values.size != values.distinct().size) {
                    invalid = true
                }

                if (invalid) {
                    JSONObject()
                        .put("ok", false)
                        .put("error", "Provide a valid selector and 1 to 100 unique string option values")
                } else {
                    val selectorJson = JSONObject.quote(selector)
                    val valuesJson = org.json.JSONArray(values).toString()

                    evaluateJson("""(() => {
                        try {
                            const selector = $selectorJson;
                            const requested = $valuesJson;
                            const select = document.querySelector(selector);

                            if (!select) {
                                return JSON.stringify({
                                    ok: false,
                                    selector,
                                    error: "Element not found"
                                });
                            }

                            if (!(select instanceof HTMLSelectElement)) {
                                return JSON.stringify({
                                    ok: false,
                                    selector,
                                    error: "Target element is not a native HTML select"
                                });
                            }

                            if (select.disabled) {
                                return JSON.stringify({
                                    ok: false,
                                    selector,
                                    error: "Select element is disabled"
                                });
                            }

                            if (!select.multiple && requested.length !== 1) {
                                return JSON.stringify({
                                    ok: false,
                                    selector,
                                    error: "A single-select element requires exactly one value"
                                });
                            }

                            const matches = requested.map(value =>
                                Array.from(select.options).filter(option => option.value === value)
                            );

                            if (matches.some(items => items.length !== 1)) {
                                return JSON.stringify({
                                    ok: false,
                                    selector,
                                    error: "Each requested value must match exactly one existing option; selection was not changed"
                                });
                            }

                            const requestedOptions = matches.map(items => items[0]);

                            if (requestedOptions.some(option => option.matches(":disabled"))) {
                                return JSON.stringify({
                                    ok: false,
                                    selector,
                                    error: "A requested option is disabled; selection was not changed"
                                });
                            }

                            const requestedSet = new Set(requested);

                            for (const option of Array.from(select.options)) {
                                option.selected = requestedSet.has(option.value);
                            }

                            select.dispatchEvent(new Event("input", {bubbles: true}));
                            select.dispatchEvent(new Event("change", {bubbles: true}));

                            const selectedOptions = Array.from(select.selectedOptions).map(option => ({
                                text: (option.label || option.textContent || "").trim().slice(0, 300),
                                value: option.value,
                                selected: option.selected,
                                disabled: option.disabled
                            }));

                            const selectedValues = selectedOptions.map(option => option.value);
                            const verified = selectedValues.length === requested.length &&
                                requested.every(value => selectedValues.includes(value));

                            return JSON.stringify({
                                ok: verified,
                                selector,
                                tag: "select",
                                multiple: select.multiple,
                                value: select.value,
                                selectedValues,
                                selectedOptions,
                                optionCount: select.options.length,
                                error: verified ? null : "The final selected values do not match the requested values"
                            });
                        } catch (error) {
                            return JSON.stringify({
                                ok: false,
                                error: String(error)
                            });
                        }
                    })()""")
                }
            }
            "click" -> {
                val selector = command.optString("selector", "")
                evaluateJson("""(() => {
                    try {
                        const matches = document.querySelectorAll(${JSONObject.quote(selector)});
                        if (matches.length === 0) return JSON.stringify({ok:false,error:'Element not found'});
                        if (matches.length > 1) return JSON.stringify({ok:false,error:'Ambiguous selector: '+matches.length+' elements matched; use a unique selector'});
                        const e = matches[0];

                        let p = e;
                        while (p && p.nodeType === 1) {
                            const s = getComputedStyle(p);
                            if (p.hasAttribute('hidden') ||
                                s.display === 'none' ||
                                s.visibility === 'hidden' ||
                                s.visibility === 'collapse' ||
                                Number(s.opacity) <= 0 ||
                                s.pointerEvents === 'none') {
                                return JSON.stringify({ok:false,error:'Element is not visible; click rejected'});
                            }
                            p = p.parentElement;
                        }

                        if (e.matches(':disabled')) {
                            return JSON.stringify({ok:false,error:'Cannot click a disabled element'});
                        }

                        const r = e.getBoundingClientRect();
                        if (!e.getClientRects().length || r.width <= 0 || r.height <= 0) {
                            return JSON.stringify({ok:false,error:'Element has no visible area; click rejected'});
                        }

                        e.scrollIntoView({block:'center',behavior:'instant'});
                        e.click();
                        return JSON.stringify({ok:true,tag:e.tagName.toLowerCase(),text:(e.innerText||e.textContent||'').trim().slice(0,300)});
                    } catch(e) {
                        return JSON.stringify({ok:false,error:String(e)});
                    }
                })()""")
            }
            "type" -> {
                val selector = command.optString("selector", "")
                val text = command.optString("text", "")
                val clear = command.optBoolean("clear", true)
                evaluateJson("""(() => {
                    try {
                        const matches = document.querySelectorAll(${JSONObject.quote(selector)});
                        if (matches.length === 0) return JSON.stringify({ok:false,error:'Element not found'});
                        if (matches.length > 1) return JSON.stringify({ok:false,error:'Ambiguous selector: '+matches.length+' elements matched; use a unique selector'});
                        const e = matches[0];

                        const isInput = e instanceof HTMLInputElement;
                        const isTextarea = e instanceof HTMLTextAreaElement;
                        const isSelect = e instanceof HTMLSelectElement;

                        if (e.matches(':disabled')) {
                            return JSON.stringify({ok:false,error:'Cannot type into a disabled element'});
                        }

                        if ((isInput || isTextarea) && e.readOnly) {
                            return JSON.stringify({ok:false,error:'Cannot type into a readonly element'});
                        }

                        if (isSelect) {
                            return JSON.stringify({ok:false,error:'Select an option instead of typing into a select element'});
                        }

                        if (!isInput && !isTextarea && !e.isContentEditable) {
                            return JSON.stringify({ok:false,error:'Element is not an editable text field'});
                        }

                        if (isInput && !['text','search','email','url','tel','password','number'].includes(e.type)) {
                            return JSON.stringify({ok:false,error:'Typing is not supported for input type: '+e.type});
                        }

                        e.focus();
                        const add = ${JSONObject.quote(text)};

                        if (e.isContentEditable) {
                            const old = e.innerText || e.textContent || '';
                            e.textContent = ${if (clear) "add" else "old+add"};
                        } else {
                            const proto = isTextarea ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
                            const d = Object.getOwnPropertyDescriptor(proto,'value');
                            const old = e.value || '';
                            const v = ${if (clear) "add" else "old+add"};
                            if (d && d.set) d.set.call(e,v);
                            else e.value = v;
                        }

                        e.dispatchEvent(new Event('input',{bubbles:true}));
                        e.dispatchEvent(new Event('change',{bubbles:true}));
                        return JSON.stringify({ok:true,tag:e.tagName.toLowerCase(),length:(e.value||e.innerText||'').length});
                    } catch(e) {
                        return JSON.stringify({ok:false,error:String(e)});
                    }
                })()""")
            }
            "press" -> {
                val selector = command.optString("selector", "")
                val rawKey = command.optString("key", "Enter").trim()
                val requestedKey = rawKey.lowercase()
                val key = when (requestedKey) {
                    "enter" -> "Enter"
                    "tab" -> "Tab"
                    "escape", "esc" -> "Escape"
                    "backspace" -> "Backspace"
                    "delete" -> "Delete"
                    "space" -> "Space"
                    "arrowup" -> "ArrowUp"
                    "arrowdown" -> "ArrowDown"
                    "arrowleft" -> "ArrowLeft"
                    "arrowright" -> "ArrowRight"
                    "home" -> "Home"
                    "end" -> "End"
                    "pageup" -> "PageUp"
                    "pagedown" -> "PageDown"
                    else -> if (rawKey.length == 1 && ((rawKey[0].lowercaseChar() in 'a'..'z') || (rawKey[0] in '0'..'9'))) rawKey else ""
                }

                val shift = command.optBoolean("shift", false)
                val submit = command.optBoolean("submit", false)

                val keyCode = when (key) {
                    "Enter" -> KeyEvent.KEYCODE_ENTER
                    "Tab" -> KeyEvent.KEYCODE_TAB
                    "Escape" -> KeyEvent.KEYCODE_ESCAPE
                    "Backspace" -> KeyEvent.KEYCODE_DEL
                    "Delete" -> KeyEvent.KEYCODE_FORWARD_DEL
                    "Space" -> KeyEvent.KEYCODE_SPACE
                    "ArrowUp" -> KeyEvent.KEYCODE_DPAD_UP
                    "ArrowDown" -> KeyEvent.KEYCODE_DPAD_DOWN
                    "ArrowLeft" -> KeyEvent.KEYCODE_DPAD_LEFT
                    "ArrowRight" -> KeyEvent.KEYCODE_DPAD_RIGHT
                    "Home" -> KeyEvent.KEYCODE_MOVE_HOME
                    "End" -> KeyEvent.KEYCODE_MOVE_END
                    "PageUp" -> KeyEvent.KEYCODE_PAGE_UP
                    "PageDown" -> KeyEvent.KEYCODE_PAGE_DOWN
                    else -> when {
                        key.length == 1 && key[0].lowercaseChar() in 'a'..'z' ->
                            KeyEvent.KEYCODE_A + (key[0].lowercaseChar() - 'a')
                        key.length == 1 && key[0] in '0'..'9' ->
                            KeyEvent.KEYCODE_0 + (key[0] - '0')
                        else -> -1
                    }
                }

                when {
                    keyCode < 0 -> JSONObject()
                        .put("ok", false)
                        .put("error", "Unsupported key")
                    submit && key != "Enter" -> JSONObject()
                        .put("ok", false)
                        .put("error", "submit=true is only valid with Enter")
                    shift && key != "Tab" -> JSONObject()
                        .put("ok", false)
                        .put("error", "shift=true is only valid with Tab")
                    else -> {
                        // Request native WebView focus before focusing the DOM element.
                        runOnUiThread {
                            if (!browserWebView.hasFocus()) {
                                browserWebView.requestFocus()
                            }
                        }

                        val focusResult = evaluateJson("""(() => {
                            try {
                                const e=${if (selector.isBlank()) "document.activeElement" else "document.querySelector(${JSONObject.quote(selector)})"};
                                const submit=${if (submit) "true" else "false"};

                                if (!e) return JSON.stringify({ok:false,error:'Element not found'});
                                if (e.matches && e.matches(':disabled')) {
                                    return JSON.stringify({ok:false,error:'Element is disabled'});
                                }
                                if (typeof e.focus !== 'function') {
                                    return JSON.stringify({ok:false,error:'Element cannot receive focus'});
                                }
                                if (submit && !e.form) {
                                    return JSON.stringify({ok:false,error:'Submission requires an element inside a form'});
                                }

                                e.focus();
                                if (document.activeElement !== e) {
                                    return JSON.stringify({ok:false,error:'Element could not receive focus'});
                                }

                                if (${JSONObject.quote(key)} === 'Enter' && !submit && e.form &&
                                    e.tagName !== 'TEXTAREA' && !e.isContentEditable) {
                                    let guardTimer = null;
                                    const form = e.form;
                                    const removeGuard = () => {
                                        form.removeEventListener('submit', blockSubmit, true);
                                        document.removeEventListener('keyup', cleanup, true);
                                        if (guardTimer !== null) window.clearTimeout(guardTimer);
                                    };
                                    const blockSubmit = event => {
                                        event.preventDefault();
                                        removeGuard();
                                    };
                                    const cleanup = event => {
                                        if (event.key === 'Enter') removeGuard();
                                    };
                                    form.addEventListener('submit', blockSubmit, true);
                                    document.addEventListener('keyup', cleanup, true);
                                    guardTimer = window.setTimeout(removeGuard, 1500);
                                }

                                return JSON.stringify({ok:true,focused:true});
                            } catch(e) {
                                return JSON.stringify({ok:false,error:String(e)});
                            }
                        })()""")

                        if (!focusResult.optBoolean("ok", false)) {
                            focusResult
                        } else {
                            val keyboardLatch = CountDownLatch(1)
                            var downHandled = false
                            var upHandled = false
                            var dispatchError: String? = null

                            runOnUiThread {
                                try {
                                    val downTime = SystemClock.uptimeMillis()
                                    val metaState = if (shift || (key.length == 1 && key[0].isUpperCase())) KeyEvent.META_SHIFT_ON else 0

                                    downHandled = browserWebView.dispatchKeyEvent(
                                        KeyEvent(
                                            downTime, downTime,
                                            KeyEvent.ACTION_DOWN, keyCode, 0, metaState
                                        )
                                    )

                                    upHandled = browserWebView.dispatchKeyEvent(
                                        KeyEvent(
                                            downTime, SystemClock.uptimeMillis(),
                                            KeyEvent.ACTION_UP, keyCode, 0, metaState
                                        )
                                    )
                                } catch (e: Exception) {
                                    dispatchError = e.message ?: "Keyboard dispatch failed"
                                } finally {
                                    keyboardLatch.countDown()
                                }
                            }

                            if (!keyboardLatch.await(5, TimeUnit.SECONDS)) {
                                JSONObject().put("ok", false).put("error", "Keyboard dispatch timed out")
                            } else if (dispatchError != null) {
                                JSONObject().put("ok", false).put("error", dispatchError)
                            } else {
                                JSONObject()
                                    .put("ok", true)
                                    .put("key", key)
                                    .put("shift", shift)
                                    .put("submit", submit)
                                    .put("dispatch", "android")
                                    .put("downHandled", downHandled)
                                    .put("upHandled", upHandled)
                            }
                        }
                    }
                }
            }
            "scroll" -> {
                val direction = if (command.optString("direction", "down") == "up") "up" else "down"
                val amount = command.optInt("amount", 600).coerceIn(100, 1600) * if (direction == "up") -1 else 1
                evaluateJson("""(() => { window.scrollBy({top:$amount,behavior:'instant'}); return JSON.stringify({ok:true,scrollY:window.scrollY}); })()""")
            }
            "go_back" -> navigateBrowserHistory(forward = false)
            "go_forward" -> navigateBrowserHistory(forward = true)
            "reload" -> reloadBrowserPage()
            else -> JSONObject().put("ok", false).put("error", "Unsupported browser action: $action")
        }
    }

    private fun awaitBrowserNavigation(waiter: NavigationWaiter): String? {
        if (!waiter.latch.await(15, TimeUnit.SECONDS)) {
            synchronized(navigationLock) {
                if (pageLoadWaiter === waiter) pageLoadWaiter = null
            }
            return "Browser navigation timed out after 15 seconds"
        }
        return waiter.error
    }

    private fun navigateBrowserHistory(forward: Boolean): JSONObject {
        val waiter = NavigationWaiter()
        val setupLatch = CountDownLatch(1)
        var canNavigate = false
        var beforeIndex = -1
        var beforeUrl = ""
        var setupError: String? = null

        runOnUiThread {
            try {
                synchronized(navigationLock) {
                    if (pageLoadWaiter != null) {
                        setupError = "Another browser navigation is already in progress"
                    } else {
                        val history = browserWebView.copyBackForwardList()
                        beforeIndex = history.currentIndex
                        beforeUrl = browserWebView.url ?: ""
                        canNavigate = if (forward) browserWebView.canGoForward() else browserWebView.canGoBack()

                        if (canNavigate) {
                            pageLoadWaiter = waiter
                            if (forward) browserWebView.goForward() else browserWebView.goBack()
                        }
                    }
                }
            } catch (e: Exception) {
                setupError = e.message ?: "Could not start browser history navigation"
                synchronized(navigationLock) {
                    if (pageLoadWaiter === waiter) pageLoadWaiter = null
                }
            } finally {
                setupLatch.countDown()
            }
        }

        if (!setupLatch.await(5, TimeUnit.SECONDS)) {
            synchronized(navigationLock) {
                if (pageLoadWaiter === waiter) pageLoadWaiter = null
            }
            return JSONObject().put("ok", false).put("error", "Timed out preparing browser history navigation")
        }
        if (setupError != null) return JSONObject().put("ok", false).put("error", setupError)
        if (!canNavigate) {
            val message = if (forward) "No next page is available in browser history"
            else "No previous page is available in browser history"
            return JSONObject().put("ok", false).put("error", message)
        }

        val navigationError = awaitBrowserNavigation(waiter)
        if (navigationError != null) return JSONObject().put("ok", false).put("error", navigationError)

        val verifyLatch = CountDownLatch(1)
        var afterIndex = -1
        var afterUrl = ""
        var verifyError: String? = null
        runOnUiThread {
            try {
                val history = browserWebView.copyBackForwardList()
                afterIndex = history.currentIndex
                afterUrl = browserWebView.url ?: ""
            } catch (e: Exception) {
                verifyError = e.message ?: "Could not verify browser history position"
            } finally {
                verifyLatch.countDown()
            }
        }

        if (!verifyLatch.await(5, TimeUnit.SECONDS)) {
            return JSONObject().put("ok", false).put("error", "Timed out verifying browser history position")
        }
        if (verifyError != null) return JSONObject().put("ok", false).put("error", verifyError)

        val historyMoved = if (forward) afterIndex > beforeIndex else afterIndex < beforeIndex
        if (!historyMoved) {
            return JSONObject().put("ok", false)
                .put("error", "Browser history position did not change after the navigation completed")
                .put("url", afterUrl)
        }

        return JSONObject().put("ok", true).put("url", afterUrl)
            .put("fromUrl", beforeUrl).put("historyIndex", afterIndex)
    }

    private fun reloadBrowserPage(): JSONObject {
        val waiter = NavigationWaiter()
        val setupLatch = CountDownLatch(1)
        var beforeUrl = ""
        var setupError: String? = null

        runOnUiThread {
            try {
                synchronized(navigationLock) {
                    if (pageLoadWaiter != null) {
                        setupError = "Another browser navigation is already in progress"
                    } else {
                        beforeUrl = browserWebView.url ?: ""
                        if (beforeUrl.isBlank()) {
                            setupError = "No browser page is available to reload"
                        } else {
                            pageLoadWaiter = waiter
                            browserWebView.reload()
                        }
                    }
                }
            } catch (e: Exception) {
                setupError = e.message ?: "Could not start browser reload"
                synchronized(navigationLock) {
                    if (pageLoadWaiter === waiter) pageLoadWaiter = null
                }
            } finally {
                setupLatch.countDown()
            }
        }

        if (!setupLatch.await(5, TimeUnit.SECONDS)) {
            synchronized(navigationLock) {
                if (pageLoadWaiter === waiter) pageLoadWaiter = null
            }
            return JSONObject().put("ok", false).put("error", "Timed out preparing browser reload")
        }
        if (setupError != null) return JSONObject().put("ok", false).put("error", setupError)

        val navigationError = awaitBrowserNavigation(waiter)
        if (navigationError != null) return JSONObject().put("ok", false).put("error", navigationError)

        val verifyLatch = CountDownLatch(1)
        var afterUrl = ""
        var verifyError: String? = null
        runOnUiThread {
            try {
                afterUrl = browserWebView.url ?: ""
            } catch (e: Exception) {
                verifyError = e.message ?: "Could not verify reloaded browser page"
            } finally {
                verifyLatch.countDown()
            }
        }

        if (!verifyLatch.await(5, TimeUnit.SECONDS)) {
            return JSONObject().put("ok", false).put("error", "Timed out verifying reloaded browser page")
        }
        if (verifyError != null) return JSONObject().put("ok", false).put("error", verifyError)

        return JSONObject().put("ok", true).put("url", afterUrl).put("reloaded", true)
    }

    private fun signalNavigationComplete(error: String? = null) {
        synchronized(navigationLock) {
            val waiter = pageLoadWaiter
            if (waiter != null) {
                waiter.error = error
                waiter.latch.countDown()
                pageLoadWaiter = null
            }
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

    internal fun updateBridgeStatus(connected: Boolean) {
        runOnUiThread {
            if (::bridgeStatusView.isInitialized) {
                bridgeStatusView.text = if (connected) {
                    "Android backend bridge connected"
                } else {
                    "Android backend bridge reconnecting"
                }
                bridgeStatusView.setTextColor(
                    if (connected) Color.rgb(90, 210, 145) else Color.rgb(255, 190, 90)
                )
            }
        }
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
        if (::backendPoller.isInitialized) backendPoller.stop()
        if (::bridgeServer.isInitialized) bridgeServer.stop()
        if (::consoleWebView.isInitialized) consoleWebView.destroy()
        if (::browserWebView.isInitialized) browserWebView.destroy()
        super.onDestroy()
    }

    companion object {
        const val BRIDGE_PORT = 17878
        const val CONSOLE_URL = "http://127.0.0.1:3000/"

        private const val OBSERVE_SCRIPT = """(() => { try { const visible=e=>{const s=getComputedStyle(e);return s.display!=='none'&&s.visibility!=='hidden'&&e.getClientRects().length>0;}; const path=e=>{if(e.id)return '#'+CSS.escape(e.id);let p=e,a=[];while(p&&p.nodeType===1&&p!==document.documentElement){let s=p.tagName.toLowerCase(),par=p.parentElement;if(par){let ss=[...par.children].filter(x=>x.tagName===p.tagName);if(ss.length>1)s+=':nth-of-type('+(ss.indexOf(p)+1)+')';}a.unshift(s);p=par;}return a.join(' > ');}; const isSensitive=element=>{
                    const fieldSelector="input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]";
                    const field=element&&element.closest?(element.matches&&element.matches(fieldSelector)?element:element.closest(fieldSelector)):null;
                    if(!field)return false;
                    if(field.tagName==="TEXTAREA"||field.isContentEditable||field.getAttribute("role")==="textbox"||String(field.type||"").toLowerCase()==="password")return true;
                    const identity=[field.name||"",field.id||"",field.getAttribute("name")||"",field.getAttribute("id")||"",field.getAttribute("placeholder")||"",field.getAttribute("aria-label")||"",field.getAttribute("autocomplete")||""].join(" ").toLowerCase();
                    return /(password|passwd|token|secret|auth|session|credential|signature|csrf|api[_-]?key|cc[_-]?(number|exp|csc)|card[_-]?(number|no)|cvv|cvc|security[_-]?code|social[_-]?security|ssn|bank[_-]?account|account[_-]?number|routing[_-]?number|one[_-]?time[_-]?code|otp|passport|national[_-]?id|tax[_-]?id|iban|swift[_-]?code|bic|date[_-]?of[_-]?birth|birth[_-]?date|dob|transaction[_-]?amount)/i.test(identity);
                }; const safeText=root=>{if(isSensitive(root))return '[REDACTED]';const clone=root.cloneNode(true);clone.querySelectorAll('*').forEach(n=>{if(isSensitive(n)&&n.parentNode)n.replaceWith(document.createTextNode('[REDACTED]'));});return (clone.innerText||clone.textContent||'').trim().replace(/\s+/g,' ');}; const es=[...document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[role=textbox],[onclick],[contenteditable]')].filter(visible).slice(0,80).map(e=>({selector:path(e),tag:e.tagName.toLowerCase(),text:safeText(e).slice(0,180),href:e.href||'',type:e.type||'',placeholder:e.placeholder||'',ariaLabel:e.getAttribute('aria-label')||'',value:(isSensitive(e)?'[REDACTED]':(e.value||''))})); return JSON.stringify({ok:true,url:location.href,title:document.title,readyState:document.readyState,text:document.body?safeText(document.body).slice(0,12000):'',elements:es}); } catch(e) { return JSON.stringify({ok:false,error:String(e)}); } })()"""
        private const val INSPECT_DOM_SCRIPT = """(() => {
            try {
                const isSensitive=element=>{
                    const fieldSelector="input,textarea,select,[contenteditable]:not([contenteditable=false]),[role=textbox]";
                    const field=element&&element.closest?(element.matches&&element.matches(fieldSelector)?element:element.closest(fieldSelector)):null;
                    if(!field)return false;
                    if(field.tagName==="TEXTAREA"||field.isContentEditable||field.getAttribute("role")==="textbox"||String(field.type||"").toLowerCase()==="password")return true;
                    const identity=[field.name||"",field.id||"",field.getAttribute("name")||"",field.getAttribute("id")||"",field.getAttribute("placeholder")||"",field.getAttribute("aria-label")||"",field.getAttribute("autocomplete")||""].join(" ").toLowerCase();
                    return /(password|passwd|token|secret|auth|session|credential|signature|csrf|api[_-]?key|cc[_-]?(number|exp|csc)|card[_-]?(number|no)|cvv|cvc|security[_-]?code|social[_-]?security|ssn|bank[_-]?account|account[_-]?number|routing[_-]?number|one[_-]?time[_-]?code|otp|passport|national[_-]?id|tax[_-]?id|iban|swift[_-]?code|bic|date[_-]?of[_-]?birth|birth[_-]?date|dob|transaction[_-]?amount)/i.test(identity);
                };

                const safeText = root => {
                    if (!root) return '';
                    if (isSensitive(root)) return '[REDACTED]';
                    const clone = root.cloneNode(true);
                    if (clone.querySelectorAll) {
                        Array.from(clone.querySelectorAll('*')).forEach(node => {
                            if (isSensitive(node) && node.parentNode) {
                                node.parentNode.replaceChild(document.createTextNode('[REDACTED]'), node);
                            }
                        });
                    }
                    return String(clone.innerText || clone.textContent || '')
                        .replace(/\s+/g, ' ')
                        .trim();
                };

                const safeUrl = raw => {
                    try {
                        const url = new URL(raw, location.href);
                        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
                        Array.from(url.searchParams.keys()).forEach(key => {
                            if (/(token|auth|password|secret|session|credential|signature|csrf|api[_-]?key)/i.test(key)) {
                                url.searchParams.set(key, '[REDACTED]');
                            }
                        });
                        url.hash = '';
                        return url.href.slice(0, 1000);
                    } catch (_) {
                        return '';
                    }
                };

                const headingNodes = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6'));
                const headings = headingNodes.slice(0, 30).map(element => ({
                    level: Number(element.tagName.substring(1)),
                    text: safeText(element).slice(0, 300)
                }));

                const linkNodes = Array.from(document.querySelectorAll('a[href]'));
                const links = linkNodes.slice(0, 30).map(anchor => ({
                    text: safeText(anchor).slice(0, 180),
                    url: safeUrl(anchor.href)
                }));

                const formNodes = Array.from(document.forms || []);
                const forms = formNodes.slice(0, 12).map(form => {
                    const fieldNodes = Array.from(form.elements || []);
                    const fields = fieldNodes.slice(0, 30).map(field => {
                        const sensitive = isSensitive(field);
                        return {
                            tag: String(field.tagName || '').toLowerCase(),
                            name: String(field.getAttribute('name') || '').slice(0, 120),
                            id: String(field.id || '').slice(0, 120),
                            type: String(field.type || '').slice(0, 40),
                            required: Boolean(field.required),
                            disabled: Boolean(field.disabled),
                            placeholder: sensitive ? '[REDACTED]' : String(field.placeholder || '').slice(0, 160),
                            autocomplete: String(field.getAttribute('autocomplete') || '').slice(0, 80)
                        };
                    });
                    return {
                        action: safeUrl(form.action || location.href),
                        method: String(form.method || 'get').toUpperCase(),
                        field_count: fieldNodes.length,
                        fields
                    };
                });

                return JSON.stringify({
                    ok: true,
                    url: safeUrl(location.href),
                    title: String(document.title || '').slice(0, 500),
                    readyState: document.readyState,
                    headings_count: headingNodes.length,
                    headings,
                    links_count: linkNodes.length,
                    links,
                    forms_count: formNodes.length,
                    forms,
                    body_excerpt: document.body ? safeText(document.body).slice(0, 12000) : ''
                });
            } catch (error) {
                return JSON.stringify({
                    ok: false,
                    error: String(error).slice(0, 500)
                });
            }
        })()"""
        private const val PAGE_INFO_SCRIPT = """(() => JSON.stringify({ok:true,url:location.href,title:document.title,readyState:document.readyState}))()"""
    }
}
