package com.smarttvplus.iptvmtc;

import android.os.SystemClock;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;

/**
 * طلبات واجهة الاشتراك ({@code player_api.php}) تُنفَّذ هنا باتصال أندرويد المباشر، لا بشبكة WebView.
 *
 * السبب (سجلّ TCL، 2026-12-03 إلى 12-05): WebView على التلفاز يحوّل طلب {@code http://online1494.org}
 * إلى https قبل إرساله، وردّ https بلا ترويسة CORS فيحجبه المتصفح، فتظهر «تعذر الاتصال بالسيرفر» مع أن
 * الاتصال المباشر من التلفاز بالعنوان نفسه (فحص المساعد، والتطبيقات الأخرى) يردّ 200 والاشتراك فعّال.
 * الاتصال المباشر لا يمرّ بتحويل المتصفح ولا بقيد CORS، وهو ما تفعله تطبيقات IPTV الأخرى.
 *
 * يُستدعى من {@code shouldInterceptRequest} (خيط شبكة WebView لا خيط الواجهة). إن تعذّر الاتصال المباشر
 * أُعيد null فيحاول WebView بطريقته كما كان.
 */
final class XtreamProxy {

    private static final int MAX_REDIRECTS = 4;

    private XtreamProxy() {}

    static WebResourceResponse intercept(WebResourceRequest req) {
        if (req == null || req.getUrl() == null || !"GET".equalsIgnoreCase(req.getMethod())) return null;
        String scheme = req.getUrl().getScheme();
        String path = req.getUrl().getPath();
        if (scheme == null || path == null || !path.endsWith("/player_api.php")) return null;
        if (!scheme.equals("http") && !scheme.equals("https")) return null;

        String host = req.getUrl().getHost();
        long t0 = SystemClock.elapsedRealtime();
        try {
            String url = req.getUrl().toString();
            String agent = req.getRequestHeaders() == null ? null : req.getRequestHeaders().get("User-Agent");
            HttpURLConnection c = null;
            int code = 0;
            for (int hop = 0; hop <= MAX_REDIRECTS; hop++) {
                c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(15000);
                c.setReadTimeout(180000); // قوائم «الكل» قد تكون عشرات آلاف السجلات
                c.setInstanceFollowRedirects(false);
                if (agent != null && !agent.isEmpty()) c.setRequestProperty("User-Agent", agent);
                code = c.getResponseCode();
                String location = c.getHeaderField("Location");
                if (code < 300 || code >= 400 || location == null) break;
                c.disconnect();
                url = new URL(new URL(url), location).toString();
            }
            // WebResourceResponse يرفض رموز 3xx: تحويل بلا نهاية يُترك لـWebView.
            if (c == null || code < 100 || code > 599 || (code >= 300 && code < 400)) return null;

            InputStream body = code >= 400 ? c.getErrorStream() : c.getInputStream();
            if (body == null) body = new ByteArrayInputStream(new byte[0]);
            if (code >= 400) {
                RemoteLog.log("neterr", "direct player_api host=" + host + " http=" + code
                        + " after=" + (SystemClock.elapsedRealtime() - t0) + "ms");
            }
            android.util.Log.d("XtreamProxy", "direct host=" + host + " http=" + code + " after="
                    + (SystemClock.elapsedRealtime() - t0) + "ms");
            Map<String, String> headers = new HashMap<>();
            headers.put("Access-Control-Allow-Origin", "*");
            headers.put("Cache-Control", "no-store");
            String reason = c.getResponseMessage();
            return new WebResourceResponse("application/json", "utf-8", code,
                    reason == null || reason.trim().isEmpty() ? "OK" : reason, headers, body);
        } catch (Exception e) {
            RemoteLog.log("neterr", "direct player_api failed host=" + host + " after="
                    + (SystemClock.elapsedRealtime() - t0) + "ms: " + e.getClass().getSimpleName() + " " + e.getMessage());
            return null;
        }
    }
}
