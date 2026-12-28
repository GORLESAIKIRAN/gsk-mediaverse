package com.gskmediaverse.app;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.graphics.Color;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.view.Gravity;
import android.view.View;
import android.view.Window;
import android.webkit.JavascriptInterface;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;

public class MainActivity extends Activity {
    private static final String APP_URL = "https://gsk-mediaverse-fullstack.onrender.com/";
    private static final String APP_HOST = "gsk-mediaverse-fullstack.onrender.com";
    private static final int FILE_CHOOSER_CODE = 2001;

    private WebView webView;
    private ProgressBar progressBar;
    private ValueCallback<Uri[]> filePathCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        Window window = getWindow();
        int brandColor = Color.parseColor("#05020c");
        window.setStatusBarColor(brandColor);
        window.setNavigationBarColor(brandColor);

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(brandColor);

        webView = new WebView(this);
        webView.setBackgroundColor(brandColor);
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        root.addView(progressBar, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, 8, Gravity.TOP
        ));

        setContentView(root);

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(true);
        settings.setAllowContentAccess(true);
        settings.setLoadWithOverviewMode(true);
        settings.setUseWideViewPort(true);

        // Native JS bridge for instant direct-to-Gallery saving via Android MediaStore
        webView.addJavascriptInterface(new AndroidBridge(), "AndroidBridge");

        // Fallback listener for plain <a download> links inside WebView
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) -> {
            String fileName = URLUtil.guessFileName(url, contentDisposition, mimeType);
            saveToGalleryAsync(url, fileName, mimeType);
        });

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                String host = uri.getHost();
                if (host != null && host.equalsIgnoreCase(APP_HOST)) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {}
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    showOfflinePage();
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (newProgress >= 100) {
                    progressBar.setVisibility(View.GONE);
                } else {
                    progressBar.setVisibility(View.VISIBLE);
                    progressBar.setProgress(newProgress);
                }
            }

            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams params
            ) {
                if (filePathCallback != null) filePathCallback.onReceiveValue(null);
                filePathCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), FILE_CHOOSER_CODE);
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
                return true;
            }
        });

        if (savedInstanceState != null) {
            webView.restoreState(savedInstanceState);
        } else {
            webView.loadUrl(APP_URL);
        }
    }

    public class AndroidBridge {
        @JavascriptInterface
        public void downloadToGallery(String rawUrl, String fileName, String format) {
            String mime = guessMime(format, fileName);
            String fullUrl = rawUrl;
            if (rawUrl.startsWith("/")) {
                fullUrl = "https://" + APP_HOST + rawUrl;
            }
            saveToGalleryAsync(fullUrl, fileName, mime);
        }
    }

    private String guessMime(String format, String fileName) {
        String f = (format == null ? "" : format).toLowerCase();
        String n = (fileName == null ? "" : fileName).toLowerCase();
        if (f.contains("mp4") || n.endsWith(".mp4")) return "video/mp4";
        if (f.contains("webm") || n.endsWith(".webm")) return "video/webm";
        if (f.contains("mov") || n.endsWith(".mov")) return "video/quicktime";
        if (f.contains("gif") || n.endsWith(".gif")) return "image/gif";
        if (f.contains("wav") || n.endsWith(".wav")) return "audio/wav";
        if (f.contains("m4a") || n.endsWith(".m4a")) return "audio/mp4";
        if (f.contains("aac") || n.endsWith(".aac")) return "audio/aac";
        return "audio/mpeg";
    }

    private void saveToGalleryAsync(String fileUrl, String fileName, String mimeType) {
        String cleanName = (fileName == null || fileName.isEmpty())
                ? "gsk_media_" + System.currentTimeMillis() + ".mp4"
                : fileName.replaceAll("[^a-zA-Z0-9._-]", "_");
        String finalMime = (mimeType == null || mimeType.isEmpty()) ? guessMime("", cleanName) : mimeType;

        runOnUiThread(() ->
                Toast.makeText(this, "Saving " + cleanName + " directly to Gallery...", Toast.LENGTH_SHORT).show()
        );

        new Thread(() -> {
            HttpURLConnection conn = null;
            InputStream in = null;
            OutputStream out = null;
            Uri insertedUri = null;
            try {
                URL url = new URL(fileUrl);
                conn = (HttpURLConnection) url.openConnection();
                conn.setRequestProperty("User-Agent", "GSK-MediaVerse-Android/1.1");
                conn.setConnectTimeout(20000);
                conn.setReadTimeout(120000);
                conn.connect();

                int code = conn.getResponseCode();
                if (code < 200 || code >= 300) {
                    throw new Exception("Server returned HTTP " + code);
                }

                in = conn.getInputStream();
                boolean isVideo = finalMime.startsWith("video/");
                boolean isImage = finalMime.startsWith("image/");
                String folderLabel;

                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    // Android 10–15: Write directly via MediaStore (shows INSTANTLY in Gallery / Photos / Music!)
                    ContentResolver resolver = getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.DISPLAY_NAME, cleanName);
                    values.put(MediaStore.MediaColumns.MIME_TYPE, finalMime);
                    values.put(MediaStore.MediaColumns.IS_PENDING, 1);

                    Uri collection;
                    if (isVideo) {
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_MOVIES + "/GSKMediaVerse");
                        collection = MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
                        folderLabel = "Gallery (Movies/GSKMediaVerse)";
                    } else if (isImage) {
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/GSKMediaVerse");
                        collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                        folderLabel = "Gallery (Pictures/GSKMediaVerse)";
                    } else {
                        values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_MUSIC + "/GSKMediaVerse");
                        collection = MediaStore.Audio.Media.EXTERNAL_CONTENT_URI;
                        folderLabel = "Music/GSKMediaVerse";
                    }

                    insertedUri = resolver.insert(collection, values);
                    if (insertedUri == null) throw new Exception("Could not create Gallery entry.");
                    out = resolver.openOutputStream(insertedUri);
                    if (out == null) throw new Exception("Could not open Gallery stream.");

                    byte[] buf = new byte[16384];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        out.write(buf, 0, read);
                    }
                    out.flush();
                    out.close();
                    out = null;

                    ContentValues done = new ContentValues();
                    done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    resolver.update(insertedUri, done, null, null);
                } else {
                    // Android 7–9 legacy public directory + MediaScanner
                    String baseType = isVideo ? Environment.DIRECTORY_MOVIES
                            : isImage ? Environment.DIRECTORY_PICTURES
                            : Environment.DIRECTORY_MUSIC;
                    File dir = new File(Environment.getExternalStoragePublicDirectory(baseType), "GSKMediaVerse");
                    if (!dir.exists()) dir.mkdirs();
                    File dest = new File(dir, cleanName);
                    out = new FileOutputStream(dest);
                    byte[] buf = new byte[16384];
                    int read;
                    while ((read = in.read(buf)) != -1) {
                        out.write(buf, 0, read);
                    }
                    out.flush();
                    out.close();
                    out = null;

                    MediaScannerConnection.scanFile(
                            this,
                            new String[]{dest.getAbsolutePath()},
                            new String[]{finalMime},
                            null
                    );
                    folderLabel = isVideo ? "Gallery (Movies/GSKMediaVerse)"
                            : isImage ? "Gallery (Pictures/GSKMediaVerse)"
                            : "Music/GSKMediaVerse";
                }

                String finalMsg = "Saved to " + folderLabel + ": " + cleanName;
                runOnUiThread(() -> Toast.makeText(this, finalMsg, Toast.LENGTH_LONG).show());
            } catch (Exception e) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && insertedUri != null) {
                    try { getContentResolver().delete(insertedUri, null, null); } catch (Exception ignored) {}
                }
                String err = "Save failed: " + e.getMessage();
                runOnUiThread(() -> Toast.makeText(this, err, Toast.LENGTH_LONG).show());
            } finally {
                try { if (in != null) in.close(); } catch (Exception ignored) {}
                try { if (out != null) out.close(); } catch (Exception ignored) {}
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == FILE_CHOOSER_CODE && filePathCallback != null) {
            Uri[] results = null;
            if (resultCode == RESULT_OK && data != null) {
                results = WebChromeClient.FileChooserParams.parseResult(resultCode, data);
            }
            filePathCallback.onReceiveValue(results);
            filePathCallback = null;
        }
    }

    private void showOfflinePage() {
        String html = "<!doctype html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>"
                + "<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;"
                + "background:#05020c;color:#fff;font-family:sans-serif;text-align:center;padding:24px}"
                + "h1{color:#06b6d4;margin-bottom:8px}p{color:#cbd5e1;line-height:1.5}"
                + "button{margin-top:16px;border:0;border-radius:999px;padding:12px 28px;font-weight:700;"
                + "background:linear-gradient(135deg,#7c3aed,#06b6d4);color:#fff;font-size:16px}</style></head>"
                + "<body><div><h1>GSK MediaVerse</h1><p>Check your internet connection and tap Retry.</p>"
                + "<button onclick=\"location.href='" + APP_URL + "'\">Retry</button></div></body></html>";
        webView.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        webView.saveState(outState);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
