package com.smarttvplus.iptvmtc;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.graphics.Color;
import android.graphics.Path;
import android.graphics.PixelFormat;
import android.graphics.Rect;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * «يدا المساعد» (طلب أبي فيصل 2026-11-29: «اجعل الذكاء في التطبيق بصلاحيات لا نهائية ويستأذنني في كل
 * ما يفعل فقط»): يقرأ المساعد الشاشة الظاهرة في أي تطبيق ويضغط ويكتب ويمرّر ويفتح أي تطبيق أو نشاط أو
 * صفحة إعدادات وينفّذ أوامر الصدفة وينزّل ملفات APK ويثبّتها. القيد الوحيد: الاستئذان، وهو عن مجموعة
 * الأعمال لا عن كل خطوة (توضيح أبي فيصل في اليوم نفسه): المساعد يعرض خطته كاملة بـask_permission في نافذة
 * فوق كل التطبيقات (نعم / لا، ومهلتها 90 ثانية ثم تُعدّ رفضاً)، فإن وافق نفّذ خطواتها كلها بلا سؤال آخر.
 * وإن بدأ بإجراء بلا خطة موافَق عليها استؤذن عن ذلك الإجراء وحده. القراءة والانتظار بلا استئذان.
 *
 * قراءة الشاشة والضغط يمرّان بخدمة الإتاحة ({@link RemoteKeyAccessibilityService})، فلا يعملان إلا وهي
 * مفعّلة. وما سواهما (الفتح، الصدفة، التثبيت) يعمل بدونها ما وُجدت وسيلة لعرض الاستئذان.
 */
final class AiHands {

    static final List<String> ACTIONS = Arrays.asList(
            "read_screen", "wait", "ask_permission", "click", "focus", "type", "scroll", "tap", "key",
            "launch_app", "open_url", "open_settings", "intent", "shell", "install_apk");

    private static final String NEED_SVC = "لم يُنفَّذ: يلزم تفعيل خدمة myTv+ في «تسهيل الاستخدام» من إعدادات "
            + "الجهاز (وبعد تحديث التطبيق قد يلزم إطفاؤها وتشغيلها مرة)";

    private static final String NO_WAY = "لم يُنفَّذ: لا وسيلة لعرض الاستئذان على الشاشة. يلزم تفعيل خدمة myTv+ في "
            + "«تسهيل الاستخدام» أو منح إذن «الظهور فوق التطبيقات»، أو أن يكون myTv+ هو الظاهر.";

    /** وافق أبو فيصل على مجموعة الأعمال الجارية: يُصفَّر عند بدء كل طلب جديد وعند كل استئذان جديد */
    static volatile boolean allowAll;

    private static final List<AccessibilityNodeInfo> nodes = new ArrayList<>();
    private static final Handler ui = new Handler(Looper.getMainLooper());

    private AiHands() {}

    static String run(Context app, JSONObject in, JSONArray actions) throws Exception {
        String action = in.optString("action", "");
        String target = in.optString("target", "").trim();
        String value = in.optString("value", "");
        String why = in.optString("why", "").trim();
        RemoteKeyAccessibilityService svc = RemoteKeyAccessibilityService.instance;

        if ("read_screen".equals(action)) return readScreen(svc);
        if ("wait".equals(action)) {
            int s = 2;
            try { s = Integer.parseInt(value.trim()); } catch (Exception ignored) {}
            Thread.sleep(Math.max(1, Math.min(15, s)) * 1000L);
            return "انتظرتُ";
        }
        if (!ACTIONS.contains(action)) return "أمر غير معروف: " + action;
        if ("ask_permission".equals(action)) {
            allowAll = false;
            if (value.trim().length() == 0) return "اكتب في value ما ستفعله في هذه المجموعة";
            int c = ask(app, value.trim(), why);
            RemoteLog.log("hands", "ask_permission consent=" + c + " plan=" + cut(value, 400));
            if (c < 0) return NO_WAY;
            if (c == 0) return "رفض أبو فيصل هذه المجموعة (أو انتهت مهلة الاستئذان). لا تنفّذ شيئاً منها، واسأله ماذا يريد.";
            allowAll = true;
            JSONObject a = new JSONObject();
            a.put("action", "استئذان");
            a.put("reason", cut(value.trim(), 300));
            a.put("result", "وافق");
            actions.put(a);
            return "وافق أبو فيصل. نفّذ خطوات هذه المجموعة كلها بلا سؤال آخر. وما خرج عمّا وصفتَه فاستأذن له بمجموعة جديدة.";
        }

        String desc = describe(svc, action, target, value);
        int consent = ask(app, desc, why);
        RemoteLog.log("hands", action + " target=" + target + " value=" + cut(value, 200) + " consent=" + consent);
        if (consent < 0) return NO_WAY;
        if (consent == 0) return "رفض أبو فيصل هذا الإجراء (أو انتهت مهلة الاستئذان). لا تكرره، واسأله ماذا يريد.";

        Thread.sleep(350);   // لتزول نافذة الاستئذان ويعود التركيز لما تحتها
        String res;
        try {
            res = exec(app, svc, action, target, value);
        } catch (Exception e) {
            res = "لم يُنفَّذ: " + e;
        }
        RemoteLog.log("hands", action + " -> " + cut(res, 300));
        JSONObject a = new JSONObject();
        a.put("action", "يد:" + action);
        a.put("reason", desc);
        a.put("result", cut(res, 200));
        actions.put(a);
        return res;
    }

    /* ---------- وصف الإجراء للمستخدم ---------- */

    private static String describe(RemoteKeyAccessibilityService svc, String action, String target, String value) {
        switch (action) {
            case "click": return "الضغط على «" + label(svc, target) + "»";
            case "focus": return "نقل المؤشر إلى «" + label(svc, target) + "»";
            case "type": return "كتابة «" + cut(value, 120) + "» في «" + label(svc, target) + "»";
            case "scroll": return "تمرير " + ("backward".equals(value.trim()) ? "للخلف" : "للأمام")
                    + (target.length() > 0 ? " في «" + label(svc, target) + "»" : " في الشاشة");
            case "tap": return "لمس الشاشة عند النقطة " + value;
            case "key": return "ضغط الزر: " + value;
            case "launch_app": return "فتح التطبيق " + value;
            case "open_url": return "فتح الرابط:\n" + cut(value, 200);
            case "open_settings": return "فتح صفحة الإعدادات:\n" + value;
            case "intent": return "تشغيل نشاط في الجهاز:\n" + cut(value, 300);
            case "shell": return "تنفيذ أمر في الجهاز:\n" + cut(value, 300);
            case "install_apk": return "تنزيل ملف تطبيق وتثبيته من:\n" + cut(value, 200);
            default: return action;
        }
    }

    private static String label(RemoteKeyAccessibilityService svc, String target) {
        AccessibilityNodeInfo n = resolve(svc, target, false);
        if (n == null) return target;
        String t = text(n);
        return t.length() > 0 ? cut(t, 80) : target + " (" + simple(n.getClassName()) + ")";
    }

    /* ---------- الاستئذان ---------- */

    /** @return 1 موافقة، 0 رفض أو مهلة، -1 لا وسيلة للعرض. يُنادى من خيط خلفي. */
    private static int ask(Context app, final String desc, final String why) {
        if (allowAll) return 1;
        final RemoteKeyAccessibilityService svc = RemoteKeyAccessibilityService.instance;
        final MainActivity act = MainActivity.current;
        final boolean overlay = svc == null && FloatFrame.canOverlay();
        final boolean dialog = svc == null && !overlay && act != null && !act.isFinishing() && !act.isDestroyed();
        if (svc == null && !overlay && !dialog) return -1;

        final int[] answer = {0};
        final CountDownLatch done = new CountDownLatch(1);
        final Runnable[] close = new Runnable[1];
        ui.post(() -> {
            try {
                final Context ctx = svc != null ? svc : overlay ? app : act;
                float d = ctx.getResources().getDisplayMetrics().density;
                int pad = Math.round(22 * d);

                LinearLayout box = new LinearLayout(ctx) {
                    @Override public boolean dispatchKeyEvent(KeyEvent e) {
                        if (e.getKeyCode() == KeyEvent.KEYCODE_BACK) {
                            if (e.getAction() == KeyEvent.ACTION_UP) { answer[0] = 0; close[0].run(); }
                            return true;
                        }
                        return super.dispatchKeyEvent(e);
                    }
                };
                box.setOrientation(LinearLayout.VERTICAL);
                box.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
                box.setPadding(pad, pad, pad, pad);
                GradientDrawable bg = new GradientDrawable();
                bg.setColor(0xF2101830);
                bg.setCornerRadius(16 * d);
                bg.setStroke(Math.round(2 * d), 0xFF4FC3F7);
                box.setBackground(bg);

                TextView title = new TextView(ctx);
                title.setText("🤖 المساعد يستأذنك");
                title.setTextColor(0xFF4FC3F7);
                title.setTextSize(22);
                box.addView(title);

                TextView msg = new TextView(ctx);
                msg.setText(desc + (why.length() > 0 ? "\n\nالسبب: " + why : ""));
                msg.setTextColor(Color.WHITE);
                msg.setTextSize(20);
                msg.setPadding(0, pad / 2, 0, pad);
                box.addView(msg);

                LinearLayout row = new LinearLayout(ctx);
                row.setOrientation(LinearLayout.HORIZONTAL);
                row.setLayoutDirection(View.LAYOUT_DIRECTION_RTL);
                box.addView(row);
                final String[] labels = {"نعم", "لا"};
                final int[] values = {1, 0};
                Button first = null;
                for (int i = 0; i < labels.length; i++) {
                    final int v = values[i];
                    final Button b = new Button(ctx);
                    b.setText(labels[i]);
                    b.setTextSize(18);
                    b.setAllCaps(false);
                    b.setFocusable(true);
                    b.setFocusableInTouchMode(true);
                    b.setTextColor(Color.WHITE);
                    final GradientDrawable g = new GradientDrawable();
                    g.setCornerRadius(10 * d);
                    g.setColor(0xFF263255);
                    b.setBackground(g);
                    b.setPadding(pad, pad / 2, pad, pad / 2);
                    b.setOnFocusChangeListener((view, has) -> {
                        g.setColor(has ? 0xFF0288D1 : 0xFF263255);
                        g.setStroke(has ? Math.round(3 * d) : 0, Color.WHITE);
                    });
                    b.setOnClickListener(view -> { answer[0] = v; close[0].run(); });
                    LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    blp.setMarginEnd(pad / 2);
                    row.addView(b, blp);
                    if (first == null) first = b;
                }

                if (dialog) {
                    final android.app.AlertDialog dlg = new android.app.AlertDialog.Builder(act)
                            .setView(box).setCancelable(false).create();
                    close[0] = () -> { try { dlg.dismiss(); } catch (Exception ignored) {} done.countDown(); };
                    dlg.show();
                } else {
                    final WindowManager wm = (WindowManager) ctx.getSystemService(Context.WINDOW_SERVICE);
                    int type = svc != null ? WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY
                            : WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY;
                    WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                            Math.round(ctx.getResources().getDisplayMetrics().widthPixels * 0.6f),
                            WindowManager.LayoutParams.WRAP_CONTENT, type,
                            WindowManager.LayoutParams.FLAG_DIM_BEHIND, PixelFormat.TRANSLUCENT);
                    lp.dimAmount = 0.5f;
                    lp.gravity = Gravity.CENTER;
                    final View v = box;
                    close[0] = () -> { try { wm.removeView(v); } catch (Exception ignored) {} done.countDown(); };
                    wm.addView(box, lp);
                }
                if (first != null) first.requestFocus();
            } catch (Throwable t) {
                RemoteLog.log("hands", "ask failed: " + t);
                answer[0] = -1;
                done.countDown();
            }
        });
        try {
            if (!done.await(90, TimeUnit.SECONDS)) {
                answer[0] = 0;
                ui.post(() -> { if (close[0] != null) close[0].run(); });
            }
        } catch (InterruptedException ignored) {}
        return answer[0];
    }

    /* ---------- قراءة الشاشة ---------- */

    private static String readScreen(RemoteKeyAccessibilityService svc) {
        if (svc == null) return NEED_SVC;
        AccessibilityNodeInfo root = root(svc);
        if (root == null) return "لا نافذة مقروءة الآن. إن تكرر ذلك فخدمة myTv+ في «تسهيل الاستخدام» تحتاج إطفاءً "
                + "وتشغيلاً بعد التحديث لتأخذ صلاحية قراءة الشاشة.";
        synchronized (nodes) {
            nodes.clear();
            StringBuilder sb = new StringBuilder();
            sb.append("التطبيق الظاهر: ").append(root.getPackageName()).append('\n');
            walk(root, sb, 0);
            if (nodes.isEmpty()) sb.append("(لا عناصر مقروءة في هذه النافذة: قد تكون فيديو أو WebView بلا وصف)\n");
            sb.append("الأرقام بعد # تُستعمل في target، وتتغير بعد كل قراءة.");
            return sb.toString();
        }
    }

    private static AccessibilityNodeInfo root(RemoteKeyAccessibilityService svc) {
        try {
            AccessibilityNodeInfo r = svc.getRootInActiveWindow();
            if (r != null) return r;
            for (android.view.accessibility.AccessibilityWindowInfo w : svc.getWindows()) {
                if (w.getRoot() != null) return w.getRoot();
            }
        } catch (Throwable ignored) {}
        return null;
    }

    private static void walk(AccessibilityNodeInfo n, StringBuilder sb, int depth) {
        if (n == null || nodes.size() >= 220 || depth > 40) return;
        if (n.isVisibleToUser()) {
            String t = text(n);
            boolean act = n.isClickable() || n.isEditable() || n.isCheckable() || n.isScrollable() || n.isFocused();
            if (t.length() > 0 || act) {
                Rect r = new Rect();
                n.getBoundsInScreen(r);
                sb.append('#').append(nodes.size()).append(' ').append(simple(n.getClassName()));
                if (t.length() > 0) sb.append(" «").append(cut(t, 90)).append('»');
                if (n.isFocused()) sb.append(" [المؤشر هنا]");
                if (n.isClickable()) sb.append(" [يُضغط]");
                if (n.isEditable()) sb.append(" [حقل كتابة]");
                if (n.isCheckable()) sb.append(n.isChecked() ? " [مفعّل]" : " [غير مفعّل]");
                if (n.isScrollable()) sb.append(" [يُمرَّر]");
                if (!n.isEnabled()) sb.append(" [معطَّل]");
                sb.append(" @").append(r.centerX()).append(',').append(r.centerY()).append('\n');
                nodes.add(n);
            }
        }
        for (int i = 0; i < n.getChildCount(); i++) walk(n.getChild(i), sb, depth + 1);
    }

    private static String text(AccessibilityNodeInfo n) {
        CharSequence t = n.getText(), d = n.getContentDescription();
        String s = t != null && t.length() > 0 ? t.toString() : d != null ? d.toString() : "";
        return s.replace('\n', ' ').trim();
    }

    private static String simple(CharSequence cls) {
        if (cls == null) return "?";
        String s = cls.toString();
        return s.substring(s.lastIndexOf('.') + 1);
    }

    /** target رقم من آخر قراءة للشاشة، أو نص يُبحث عنه في النافذة الظاهرة */
    private static AccessibilityNodeInfo resolve(RemoteKeyAccessibilityService svc, String target, boolean refresh) {
        if (svc == null || target.length() == 0) return null;
        String t = target.startsWith("#") ? target.substring(1) : target;
        try {
            int i = Integer.parseInt(t.trim());
            synchronized (nodes) {
                if (i < 0 || i >= nodes.size()) return null;
                AccessibilityNodeInfo n = nodes.get(i);
                if (refresh) n.refresh();
                return n;
            }
        } catch (NumberFormatException ignored) {}
        AccessibilityNodeInfo root = root(svc);
        if (root == null) return null;
        List<AccessibilityNodeInfo> found = root.findAccessibilityNodeInfosByText(target);
        if (found == null) return null;
        for (AccessibilityNodeInfo n : found) if (n.isVisibleToUser()) return n;
        return null;
    }

    /* ---------- التنفيذ ---------- */

    private static String exec(Context app, RemoteKeyAccessibilityService svc, String action, String target, String value)
            throws Exception {
        switch (action) {
            case "click": {
                if (svc == null) return NEED_SVC;
                AccessibilityNodeInfo n = resolve(svc, target, true);
                if (n == null) return "لم أجد العنصر «" + target + "» في الشاشة. اقرأ الشاشة من جديد.";
                for (AccessibilityNodeInfo p = n; p != null; p = p.getParent()) {
                    if (p.isClickable()) {
                        if (p.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return "ضُغط. اقرأ الشاشة لترى النتيجة.";
                        break;
                    }
                }
                Rect r = new Rect();
                n.getBoundsInScreen(r);
                return tap(svc, r.centerX(), r.centerY());
            }
            case "focus": {
                if (svc == null) return NEED_SVC;
                AccessibilityNodeInfo n = resolve(svc, target, true);
                if (n == null) return "لم أجد العنصر «" + target + "»";
                for (AccessibilityNodeInfo p = n; p != null; p = p.getParent()) {
                    if (p.isFocusable()) return p.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
                            ? "نُقل المؤشر" : "رفض العنصر المؤشر";
                }
                return "العنصر لا يقبل المؤشر";
            }
            case "type": {
                if (svc == null) return NEED_SVC;
                AccessibilityNodeInfo n = resolve(svc, target, true);
                if (n == null) return "لم أجد الحقل «" + target + "»";
                Bundle b = new Bundle();
                b.putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, value);
                return n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, b) ? "كُتب النص" : "رفض الحقل الكتابة";
            }
            case "scroll": {
                if (svc == null) return NEED_SVC;
                AccessibilityNodeInfo n = target.length() > 0 ? resolve(svc, target, true) : null;
                if (n == null) n = firstScrollable(root(svc));
                for (AccessibilityNodeInfo p = n; p != null; p = p.getParent()) {
                    if (p.isScrollable()) {
                        return p.performAction("backward".equals(value.trim())
                                ? AccessibilityNodeInfo.ACTION_SCROLL_BACKWARD : AccessibilityNodeInfo.ACTION_SCROLL_FORWARD)
                                ? "مُرِّرت. اقرأ الشاشة من جديد." : "لا مزيد للتمرير في هذا الاتجاه";
                    }
                }
                return "لا عنصر يُمرَّر في الشاشة";
            }
            case "tap": {
                if (svc == null) return NEED_SVC;
                String[] xy = value.split("[,\\s]+");
                return tap(svc, Integer.parseInt(xy[0].trim()), Integer.parseInt(xy[1].trim()));
            }
            case "key":
                return key(svc, value.trim());
            case "launch_app": {
                android.content.pm.PackageManager pm = app.getPackageManager();
                Intent in = pm.getLeanbackLaunchIntentForPackage(value.trim());
                if (in == null) in = pm.getLaunchIntentForPackage(value.trim());
                if (in == null) return "لا تطبيق بهذه الحزمة: " + value;
                return start(app, svc, in, "فُتح التطبيق");
            }
            case "open_url":
                return start(app, svc, new Intent(Intent.ACTION_VIEW, Uri.parse(value.trim())), "فُتح الرابط");
            case "open_settings": {
                String a = value.trim();
                Intent in = new Intent(a.length() > 0 ? a : android.provider.Settings.ACTION_SETTINGS);
                if (a.contains("APPLICATION_DETAILS") || a.contains("MANAGE_UNKNOWN_APP_SOURCES")
                        || a.contains("MANAGE_OVERLAY")) {
                    in.setData(Uri.parse("package:" + (target.length() > 0 ? target : app.getPackageName())));
                }
                String res = start(app, svc, in, "فُتحت صفحة الإعدادات");
                if (!res.startsWith("لم يُنفَّذ")) return res;
                // أجهزة التلفاز والبوكسات (ومنها المقلَّدة) قد لا تعرّف الإجراء القياسي: نفتح تطبيق الإعدادات نفسه
                android.content.pm.PackageManager pm = app.getPackageManager();
                for (String pkg : new String[]{"com.android.tv.settings", "com.android.settings",
                        "com.google.android.tv.settings", "com.xiaomi.mitv.settings", "com.tcl.settings"}) {
                    Intent li = pm.getLeanbackLaunchIntentForPackage(pkg);
                    if (li == null) li = pm.getLaunchIntentForPackage(pkg);
                    if (li == null) {
                        li = new Intent(Intent.ACTION_MAIN).setPackage(pkg);
                        if (pm.resolveActivity(li, 0) == null) continue;
                    }
                    String r2 = start(app, svc, li, "فُتح تطبيق الإعدادات " + pkg + " (الإجراء " + a + " غير معرَّف في هذا الجهاز)");
                    if (!r2.startsWith("لم يُنفَّذ")) return r2;
                }
                return res + "\nجرّب shell بالأمر: pm list packages | grep -i settings ثم launch_app أو intent.";
            }
            case "intent": {
                JSONObject o = new JSONObject(value);
                Intent in = new Intent();
                if (o.optString("action").length() > 0) in.setAction(o.optString("action"));
                if (o.optString("data").length() > 0) in.setData(Uri.parse(o.optString("data")));
                if (o.optString("package").length() > 0 && o.optString("class").length() > 0) {
                    in.setClassName(o.optString("package"), o.optString("class"));
                } else if (o.optString("package").length() > 0) {
                    in.setPackage(o.optString("package"));
                }
                if (o.optString("category").length() > 0) in.addCategory(o.optString("category"));
                JSONObject ex = o.optJSONObject("extras");
                if (ex != null) {
                    for (java.util.Iterator<String> it = ex.keys(); it.hasNext(); ) {
                        String k = it.next();
                        Object v = ex.get(k);
                        if (v instanceof Boolean) in.putExtra(k, (Boolean) v);
                        else if (v instanceof Integer) in.putExtra(k, (Integer) v);
                        else in.putExtra(k, String.valueOf(v));
                    }
                }
                if ("broadcast".equals(o.optString("type"))) {
                    app.sendBroadcast(in);
                    return "أُرسل البث";
                }
                return start(app, svc, in, "شُغّل النشاط");
            }
            case "shell":
                return shell(value);
            case "install_apk":
                return install(app, value.trim());
            default:
                return "أمر غير معروف: " + action;
        }
    }

    private static AccessibilityNodeInfo firstScrollable(AccessibilityNodeInfo n) {
        if (n == null) return null;
        if (n.isScrollable() && n.isVisibleToUser()) return n;
        for (int i = 0; i < n.getChildCount(); i++) {
            AccessibilityNodeInfo f = firstScrollable(n.getChild(i));
            if (f != null) return f;
        }
        return null;
    }

    private static String tap(RemoteKeyAccessibilityService svc, int x, int y) throws Exception {
        Path p = new Path();
        p.moveTo(x, y);
        GestureDescription g = new GestureDescription.Builder()
                .addStroke(new GestureDescription.StrokeDescription(p, 0, 80)).build();
        final boolean[] ok = {false};
        final CountDownLatch done = new CountDownLatch(1);
        boolean sent = svc.dispatchGesture(g, new AccessibilityService.GestureResultCallback() {
            @Override public void onCompleted(GestureDescription d) { ok[0] = true; done.countDown(); }
            @Override public void onCancelled(GestureDescription d) { done.countDown(); }
        }, ui);
        if (!sent) return "رفض النظام اللمس (الخدمة تحتاج إطفاءً وتشغيلاً لتأخذ صلاحية اللمس)";
        done.await(3, TimeUnit.SECONDS);
        return ok[0] ? "لُمست النقطة " + x + "," + y + ". اقرأ الشاشة لترى النتيجة." : "أُلغي اللمس";
    }

    private static String key(RemoteKeyAccessibilityService svc, String k) {
        if (svc == null) return NEED_SVC;
        int a;
        switch (k) {
            case "back": a = AccessibilityService.GLOBAL_ACTION_BACK; break;
            case "home": a = AccessibilityService.GLOBAL_ACTION_HOME; break;
            case "recents": a = AccessibilityService.GLOBAL_ACTION_RECENTS; break;
            case "notifications": a = AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS; break;
            case "quick_settings": a = AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS; break;
            case "power_dialog": a = AccessibilityService.GLOBAL_ACTION_POWER_DIALOG; break;
            // أسهم الريموت متاحة لخدمات الإتاحة من أندرويد 13 فقط (GLOBAL_ACTION_DPAD_*: 16 إلى 20)
            case "up": a = 16; break;
            case "down": a = 17; break;
            case "left": a = 18; break;
            case "right": a = 19; break;
            case "center": a = 20; break;
            default: return "زر غير معروف: " + k;
        }
        if (a >= 16 && Build.VERSION.SDK_INT < 33) {
            return "لم يُنفَّذ: أسهم الريموت تحتاج أندرويد 13، وهذا الجهاز أقدم. استعمل focus لنقل المؤشر وclick للضغط.";
        }
        return svc.performGlobalAction(a) ? "ضُغط الزر " + k : "رفض النظام الزر " + k;
    }

    private static String start(Context app, RemoteKeyAccessibilityService svc, Intent in, String ok) {
        try {
            HdmiWindow.selfLeaveAt = SystemClock.elapsedRealtime();   // مغادرة منا لا انتزاع
            (svc != null ? svc : app).startActivity(in.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            return ok + ". اقرأ الشاشة لترى ما ظهر.";
        } catch (Exception e) {
            return "لم يُنفَّذ: " + e;
        }
    }

    /** أمر صدفة بصلاحيات التطبيق نفسه (لا جذر): getprop وpm list وls وما شابه. مهلته 20 ثانية. */
    private static String shell(String cmd) throws Exception {
        final Process p = new ProcessBuilder("sh", "-c", cmd).redirectErrorStream(true).start();
        final StringBuilder sb = new StringBuilder();
        Thread reader = new Thread(() -> {
            try (BufferedReader r = new BufferedReader(new InputStreamReader(p.getInputStream()))) {
                String line;
                while ((line = r.readLine()) != null && sb.length() < 6000) sb.append(line).append('\n');
            } catch (Exception ignored) {}
        });
        reader.start();
        boolean finished = p.waitFor(20, TimeUnit.SECONDS);
        if (!finished) p.destroy();
        reader.join(1000);
        return (finished ? "رمز الخروج " + p.exitValue() : "انتهت المهلة (20 ثانية)") + "\n"
                + (sb.length() > 0 ? cut(sb.toString(), 6000) : "(بلا ناتج)");
    }

    /** ينزّل APK ويفتح جلسة تثبيت. شاشة تأكيد النظام تظهر بعدها، ونتيجتها في السجلّ بالوسم install. */
    private static String install(Context app, String url) throws Exception {
        if (!url.startsWith("http")) return "لم يُنفَّذ: يلزم رابط http لملف APK";
        if (Build.VERSION.SDK_INT >= 26 && !app.getPackageManager().canRequestPackageInstalls()) {
            return "لم يُنفَّذ: myTv+ غير مسموح له بتثبيت التطبيقات. افتح الإذن بـopen_settings والقيمة "
                    + "android.settings.MANAGE_UNKNOWN_APP_SOURCES ثم فعّله وأعد المحاولة.";
        }
        byte[] data = UpdateManager.download(url, 200_000_000, null);
        File dir = new File(app.getCacheDir(), "updates");
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File apk = new File(dir, "ai_install.apk");
        try (FileOutputStream o = new FileOutputStream(apk)) { o.write(data); }
        android.content.pm.PackageInfo pi = app.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
        if (pi == null) return "لم يُثبَّت: الملف المنزَّل (" + data.length + " بايت) ليس APK صالحاً لهذا الجهاز";
        RemoteLog.log("install", "ai session for " + pi.packageName + " " + pi.versionName + " size=" + data.length);

        PackageInstaller installer = app.getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(pi.packageName);
        int sessionId = installer.createSession(params);
        try (PackageInstaller.Session session = installer.openSession(sessionId)) {
            try (InputStream in = new FileInputStream(apk);
                 OutputStream out = session.openWrite("app", 0, apk.length())) {
                byte[] buf = new byte[65536];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                session.fsync(out);
            }
            Intent cb = new Intent(app, InstallResultReceiver.class).setAction(UpdateManager.ACTION_INSTALL_RESULT);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= 0x02000000;   // FLAG_MUTABLE
            session.commit(PendingIntent.getBroadcast(app, sessionId, cb, flags).getIntentSender());
        }
        return "نُزّل " + pi.packageName + " " + pi.versionName + " وفُتحت جلسة التثبيت. ستظهر شاشة تأكيد النظام: "
                + "انتظر ثانيتين ثم اقرأ الشاشة واضغط «تثبيت». نتيجة التثبيت تظهر في السجلّ بالوسم install.";
    }

    private static String cut(String s, int n) { return s.length() > n ? s.substring(0, n) + "…" : s; }
}
