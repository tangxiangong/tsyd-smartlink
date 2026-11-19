package com.tsydmed.smartlink;

import android.Manifest;
import android.content.*;
import android.content.pm.PackageManager;
import android.net.*;
import android.net.wifi.*;
import android.os.Build;
import android.os.SystemClock;
import org.json.JSONArray;
import org.json.JSONObject;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/** Called exclusively from Rust blocking workers. Callbacks run on Android threads. */
public final class NativeBridge {
    private NativeBridge() {}
    private static final Object permissionLock = new Object();
    private static volatile CountDownLatch permissionResult;
    private static volatile long requestId;

    static synchronized void permissionFinished(long id) {
        if (id == requestId && permissionResult != null) permissionResult.countDown();
    }

    private static void require(Context app, String... permissions) throws InterruptedException {
        synchronized (permissionLock) {
            boolean granted = true;
            for (String p : permissions) granted &= app.checkSelfPermission(p) == PackageManager.PERMISSION_GRANTED;
            if (granted) return;
            CountDownLatch latch = new CountDownLatch(1);
            long id;
            synchronized (NativeBridge.class) {
                id = ++requestId;
                permissionResult = latch;
            }
            try {
                app.startActivity(new Intent(app, PermissionActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    .putExtra("request", id).putExtra("permissions", permissions));
                if (!latch.await(60, TimeUnit.SECONDS)) throw new SecurityException("Permission request timed out");
                for (String p : permissions) {
                    if (app.checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED)
                        throw new SecurityException("Permission denied: " + p);
                }
            } finally { permissionResult = null; }
        }
    }

    public static String invoke(Context app, String action, String first, String second) throws Exception {
        WifiManager wifi = app.getSystemService(WifiManager.class);
        switch (action) {
            case "bleAvailable":
                return Boolean.toString(app.getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE));
            case "ble":
                if (Build.VERSION.SDK_INT >= 31)
                    require(app, Manifest.permission.BLUETOOTH_SCAN, Manifest.permission.BLUETOOTH_CONNECT);
                else require(app, Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION);
                Thread.currentThread().setContextClassLoader(app.getClassLoader());
                return null;
            case "interfaces":
                return interfaces(app.getSystemService(ConnectivityManager.class));
            case "wifiEnabled":
                return Boolean.toString(wifi != null && wifi.isWifiEnabled());
            case "supportsHotspot":
                return Boolean.toString(Build.VERSION.SDK_INT >= 29 && wifi != null);
            case "release":
                if (Build.VERSION.SDK_INT >= 29) LocalNetwork.release(first);
                return null;
        }
        if (wifi == null) throw new IllegalStateException("Wi-Fi unavailable");
        require(app, Manifest.permission.ACCESS_COARSE_LOCATION, Manifest.permission.ACCESS_FINE_LOCATION);
        switch (action) {
            case "currentNetwork": return currentNetwork(wifi);
            case "scan": return scan(app, wifi);
            case "join":
                if (Build.VERSION.SDK_INT < 29) throw new UnsupportedOperationException("Android 10 required");
                if (Build.VERSION.SDK_INT >= 33) require(app, Manifest.permission.NEARBY_WIFI_DEVICES);
                LocalNetwork.join(app, first, second);
                return null;
            default: throw new IllegalArgumentException("Unknown platform operation");
        }
    }

    private static String interfaces(ConnectivityManager manager) throws org.json.JSONException {
        JSONArray result = new JSONArray();
        Network bound = manager.getBoundNetworkForProcess();
        Network preferred = bound != null ? bound : manager.getActiveNetwork();
        for (Network network : manager.getAllNetworks()) {
            if (bound != null && !bound.equals(network)) continue;
            NetworkCapabilities caps = manager.getNetworkCapabilities(network);
            if (caps == null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                    || caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) continue;
            LinkProperties link = manager.getLinkProperties(network);
            if (link == null || link.getInterfaceName() == null) continue;
            for (LinkAddress address : link.getLinkAddresses()) {
                if (address.getAddress() instanceof java.net.Inet4Address)
                    result.put(new JSONArray().put(link.getInterfaceName()).put(address.getAddress().getHostAddress())
                        .put(address.getPrefixLength()).put(network.equals(preferred)));
            }
        }
        return result.toString();
    }

    private static String currentNetwork(WifiManager wifi) throws org.json.JSONException {
        String bound = Build.VERSION.SDK_INT >= 29 ? LocalNetwork.boundSsid() : null;
        WifiInfo info = wifi.getConnectionInfo();
        String name = bound != null ? bound : ssid(info);
        if (name == null || name.isEmpty()) return null;
        JSONObject network = new JSONObject().put("ssid", name).put("canShareCredentials", false);
        if (bound == null && Build.VERSION.SDK_INT >= 31) {
            int security = info.getCurrentSecurityType();
            if (security != WifiInfo.SECURITY_TYPE_UNKNOWN) {
                boolean open = security == WifiInfo.SECURITY_TYPE_OPEN;
                network.put("canShareCredentials", open).put("passwordRequired", !open);
            }
        }
        return network.toString();
    }

    private static String ssid(WifiInfo info) {
        String name = info == null ? null : info.getSSID();
        if (name == null || WifiManager.UNKNOWN_SSID.equals(name)) return null;
        // 无引号的返回值是字节的十六进制表示，设备协议需要 UTF-8 网络名称。
        return name.startsWith("\"") && name.endsWith("\"") && name.length() >= 2
            ? name.substring(1, name.length() - 1) : null;
    }

    private static String scan(Context app, WifiManager wifi) throws Exception {
        CountDownLatch done = new CountDownLatch(1);
        BroadcastReceiver receiver = new BroadcastReceiver() {
            @Override public void onReceive(Context context, Intent intent) { done.countDown(); }
        };
        app.registerReceiver(receiver, new IntentFilter(WifiManager.SCAN_RESULTS_AVAILABLE_ACTION));
        try {
            if (wifi.startScan()) done.await(6, TimeUnit.SECONDS);
            JSONArray networks = new JSONArray();
            long now = SystemClock.elapsedRealtimeNanos() / 1000;
            for (ScanResult item : wifi.getScanResults()) {
                if (now - item.timestamp <= 30_000_000 && item.SSID != null)
                    networks.put(new JSONObject().put("ssid", item.SSID).put("rssi", item.level));
            }
            return networks.toString();
        } finally { app.unregisterReceiver(receiver); }
    }

    // The request and its routing binding must live until the provisioning transaction releases them.
    private static final class LocalNetwork extends ConnectivityManager.NetworkCallback {
        static LocalNetwork active;
        final String ssid;
        final ConnectivityManager manager;
        final CountDownLatch done = new CountDownLatch(1);
        final Network previousBinding;
        Network bound;

        LocalNetwork(Context app, String ssid) {
            this.ssid = ssid;
            manager = app.getSystemService(ConnectivityManager.class);
            previousBinding = manager.getBoundNetworkForProcess();
        }

        static void join(Context app, String ssid, String password) throws Exception {
            WifiNetworkSpecifier.Builder builder = new WifiNetworkSpecifier.Builder().setSsid(ssid);
            if (!password.isEmpty()) builder.setWpa2Passphrase(password);
            NetworkRequest request = new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
                .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).setNetworkSpecifier(builder.build()).build();
            LocalNetwork session = new LocalNetwork(app, ssid);
            synchronized (LocalNetwork.class) {
                if (active != null) throw new IllegalStateException("Wi-Fi request already active");
                active = session;
                try { session.manager.requestNetwork(request, session, 55000); }
                catch (RuntimeException ex) { active = null; throw ex; }
            }
            boolean connected = false;
            try {
                session.done.await(60, TimeUnit.SECONDS);
                synchronized (LocalNetwork.class) {
                    if (active == session && session.bound != null) {
                        connected = true;
                        return;
                    }
                }
                throw new IllegalStateException("Device hotspot unavailable");
            } finally {
                synchronized (LocalNetwork.class) {
                    if (!connected && active == session) release(ssid);
                }
            }
        }

        @Override public void onAvailable(Network network) {
            synchronized (LocalNetwork.class) {
                if (active == this && manager.bindProcessToNetwork(network)) bound = network;
                done.countDown();
            }
        }
        @Override public void onUnavailable() {
            synchronized (LocalNetwork.class) {
                if (active == this) active = null;
                done.countDown();
            }
        }
        @Override public void onLost(Network network) {
            synchronized (LocalNetwork.class) {
                if (active == this && network.equals(bound)) release(ssid);
            }
        }
        static synchronized String boundSsid() { return active != null && active.bound != null ? active.ssid : null; }
        static synchronized void release(String ssid) {
            LocalNetwork session = active;
            if (session == null || !session.ssid.equals(ssid)) return;
            active = null;
            try {
                if (session.bound != null && session.bound.equals(session.manager.getBoundNetworkForProcess()))
                    if (!session.manager.bindProcessToNetwork(session.previousBinding))
                        session.manager.bindProcessToNetwork(null);
                session.manager.unregisterNetworkCallback(session);
            } finally { session.done.countDown(); }
        }
    }
}
