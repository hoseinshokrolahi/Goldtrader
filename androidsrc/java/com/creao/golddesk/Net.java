package com.creao.golddesk;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.zip.GZIPInputStream;

/** Minimal HTTPS GET used by the JS engine bridge (no API keys, no CORS). */
final class Net {
    private Net() {}

    static String get(String url, int timeoutMs) throws Exception {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(Math.min(timeoutMs, 12000));
            c.setReadTimeout(timeoutMs);
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("Accept-Encoding", "gzip");
            c.setRequestProperty("User-Agent",
                    "Mozilla/5.0 (Linux; Android) GoldDesk/1.0 XAUUSDT");
            c.setInstanceFollowRedirects(true);
            int code = c.getResponseCode();
            InputStream in;
            if (code >= 200 && code < 300) {
                in = c.getInputStream();
            } else {
                in = c.getErrorStream();
            }
            if (in == null) throw new Exception("HTTP " + code);
            if ("gzip".equalsIgnoreCase(c.getContentEncoding())) in = new GZIPInputStream(in);
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
            in.close();
            String body = out.toString("UTF-8");
            if (code < 200 || code >= 300) {
                throw new Exception("HTTP " + code + " " + (body.length() > 120 ? body.substring(0, 120) : body));
            }
            return body;
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
