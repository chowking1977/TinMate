package com.tingmate.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * 听伴 Android 壳：本地 WebView 加载打包好的课程页面。
 * 音频与字幕全部在 assets 内，不联网、不请求服务器。
 */
public class MainActivity extends Activity {
    private static final int REQ_MIC = 1001;
    private static final int REQ_EXPORT = 2001;
    private static final int REQ_IMPORT = 2002;
    private WebView webView;
    private PermissionRequest pendingAudio;
    private String pendingExportContent;
    private String importedBackup;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#f5f3ee"));

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);
        settings.setBuiltInZoomControls(false);
        settings.setTextZoom(100);
        webView.setOverScrollMode(View.OVER_SCROLL_NEVER);

        webView.addJavascriptInterface(new Bridge(), "TMApp");
        webView.setWebViewClient(new WebViewClient());
        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onPermissionRequest(PermissionRequest request) {
                boolean audio = false;
                for (String resource : request.getResources()) {
                    if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) {
                        audio = true;
                        break;
                    }
                }
                if (!audio) {
                    request.deny();
                    return;
                }
                if (hasMicPermission()) {
                    request.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
                } else {
                    pendingAudio = request;
                    requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
                }
            }
        });

        applySystemBars("light");
        if (Build.VERSION.SDK_INT >= 23 && !hasMicPermission()) {
            requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, REQ_MIC);
        }

        setContentView(webView);
        webView.loadUrl("file:///android_asset/www/index.html");
    }

    private boolean hasMicPermission() {
        return Build.VERSION.SDK_INT < 23
                || checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED;
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_MIC && pendingAudio != null) {
            if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
                pendingAudio.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE});
            } else {
                pendingAudio.deny();
            }
            pendingAudio = null;
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_EXPORT) {
            String content = pendingExportContent;
            pendingExportContent = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null && content != null) {
                try (OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                    if (out == null) throw new IllegalStateException("无法写入所选位置");
                    out.write(content.getBytes(StandardCharsets.UTF_8));
                    out.flush();
                    notifyBackup("exported");
                } catch (Exception exc) {
                    notifyBackup("failed");
                }
            } else {
                notifyBackup("failed");
            }
            return;
        }
        if (requestCode == REQ_IMPORT) {
            if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                try (InputStream in = getContentResolver().openInputStream(data.getData())) {
                    if (in == null) throw new IllegalStateException("无法读取所选文件");
                    ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                    byte[] chunk = new byte[8192];
                    int read;
                    while ((read = in.read(chunk)) != -1) buffer.write(chunk, 0, read);
                    importedBackup = buffer.toString(StandardCharsets.UTF_8.name());
                    notifyBackup("imported");
                } catch (Exception exc) {
                    notifyBackup("failed");
                }
            } else {
                notifyBackup("failed");
            }
        }
    }

    private void notifyBackup(String kind) {
        if (webView == null) return;
        webView.evaluateJavascript(
                "window.TMBackupResult&&window.TMBackupResult('" + kind + "')", null);
    }

    @Override
    public void onBackPressed() {
        if (webView == null) {
            super.onBackPressed();
            return;
        }
        webView.evaluateJavascript(
                "(function(){try{"
                        + "var s=document.getElementById('study');"
                        + "if(s&&!s.hidden&&typeof Study!=='undefined'){Study.close();return 'handled';}"
                        + "var m=document.getElementById('sheetMask');"
                        + "if(m&&!m.hidden&&typeof closeSheet==='function'){closeSheet();return 'handled';}"
                        + "return 'exit';}catch(e){return 'exit';}})()",
                new ValueCallback<String>() {
                    @Override
                    public void onReceiveValue(String value) {
                        if (value != null && value.contains("exit")) {
                            finish();
                        }
                    }
                });
    }

    /** 同步系统状态栏 / 导航栏颜色，夜间主题下使用浅色图标。 */
    private void applySystemBars(String theme) {
        int color = Color.parseColor("#f5f3ee");
        boolean dark = false;
        if ("dark".equals(theme)) {
            color = Color.parseColor("#0f1317");
            dark = true;
        } else if ("warm".equals(theme)) {
            color = Color.parseColor("#f3e8d5");
        }
        getWindow().setStatusBarColor(color);
        getWindow().setNavigationBarColor(color);
        if (Build.VERSION.SDK_INT >= 23) {
            int flags = dark ? 0 : View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
            if (Build.VERSION.SDK_INT >= 26 && !dark) {
                flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            }
            getWindow().getDecorView().setSystemUiVisibility(flags);
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private class Bridge {
        @JavascriptInterface
        public String platform() {
            return "android";
        }

        @JavascriptInterface
        public void exportBackup(final String content, final String fileName) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    if (content == null) {
                        notifyBackup("failed");
                        return;
                    }
                    pendingExportContent = content;
                    Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("application/json");
                    intent.putExtra(Intent.EXTRA_TITLE, fileName == null ? "tingmate-backup.json" : fileName);
                    try {
                        startActivityForResult(intent, REQ_EXPORT);
                    } catch (Exception exc) {
                        pendingExportContent = null;
                        notifyBackup("failed");
                    }
                }
            });
        }

        @JavascriptInterface
        public void importBackup() {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                    intent.addCategory(Intent.CATEGORY_OPENABLE);
                    intent.setType("*/*");
                    intent.putExtra(Intent.EXTRA_MIME_TYPES,
                            new String[]{"application/json", "text/plain", "application/octet-stream"});
                    try {
                        startActivityForResult(intent, REQ_IMPORT);
                    } catch (Exception exc) {
                        notifyBackup("failed");
                    }
                }
            });
        }

        @JavascriptInterface
        public String takeImportedBackup() {
            String value = importedBackup;
            importedBackup = null;
            return value == null ? "" : value;
        }

        @JavascriptInterface
        public void setTheme(final String theme) {
            runOnUiThread(new Runnable() {
                @Override
                public void run() {
                    applySystemBars(theme);
                }
            });
        }
    }
}
