package br.gov.ac.pmac.aplicacoesbpa;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Serviço em primeiro plano da gravação de trilha: continua coletando o
 * GPS com a tela bloqueada (notificação persistente + wake lock parcial)
 * até Pausar/Parar/Cancelar. Os pontos ficam persistidos em
 * SharedPreferences, então sobrevivem à suspensão/morte da WebView e são
 * sincronizados para a tela quando o app volta.
 */
public class TrackRecordingService extends Service implements LocationListener {

    public static final String ACTION_START = "br.gov.ac.pmac.aplicacoesbpa.TRACK_START";
    public static final String ACTION_PAUSE = "br.gov.ac.pmac.aplicacoesbpa.TRACK_PAUSE";
    public static final String ACTION_RESUME = "br.gov.ac.pmac.aplicacoesbpa.TRACK_RESUME";
    public static final String ACTION_STOP = "br.gov.ac.pmac.aplicacoesbpa.TRACK_STOP";
    public static final String ACTION_CANCEL = "br.gov.ac.pmac.aplicacoesbpa.TRACK_CANCEL";

    public static final String PREFS = "bpa_track_recording";
    public static final String KEY_STATE = "state"; // recording | paused
    public static final String KEY_POINTS = "points"; // JSONArray
    public static final String KEY_NAME = "name";
    public static final String KEY_START = "startTime";
    public static final String KEY_PAUSED_TOTAL = "pausedTotalMs";
    public static final String KEY_PAUSED_AT = "pausedAt";

    private static final String CHANNEL_ID = "trilha_gps";
    private static final int NOTIFICATION_ID = 4201;

    private LocationManager locationManager;
    private PowerManager.WakeLock wakeLock;

    public static void sendAction(Context context, String action, String name) {
        Intent intent = new Intent(context, TrackRecordingService.class);
        intent.setAction(action);
        if (name != null) intent.putExtra(KEY_NAME, name);
        if (ACTION_START.equals(action) || ACTION_RESUME.equals(action)) {
            ContextCompat.startForegroundService(context, intent);
        } else {
            // Serviço já está em primeiro plano (ou parado): entrega normal.
            try {
                context.startService(intent);
            } catch (IllegalStateException e) {
                ContextCompat.startForegroundService(context, intent);
            }
        }
    }

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, MODE_PRIVATE);
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : null;
        if (action == null) action = ACTION_START;

        switch (action) {
            case ACTION_START: {
                String name = intent.getStringExtra(KEY_NAME);
                SharedPreferences.Editor ed = prefs().edit();
                ed.putString(KEY_STATE, "recording");
                ed.putString(KEY_POINTS, "[]");
                ed.putString(KEY_NAME, name != null ? name : "");
                ed.putLong(KEY_START, System.currentTimeMillis());
                ed.putLong(KEY_PAUSED_TOTAL, 0L);
                ed.remove(KEY_PAUSED_AT);
                ed.apply();
                startForegroundWithNotification("Gravando trilha GPS");
                startLocationUpdates();
                break;
            }
            case ACTION_PAUSE: {
                prefs().edit()
                    .putString(KEY_STATE, "paused")
                    .putLong(KEY_PAUSED_AT, System.currentTimeMillis())
                    .apply();
                stopLocationUpdates();
                startForegroundWithNotification("Trilha pausada");
                break;
            }
            case ACTION_RESUME: {
                long pausedAt = prefs().getLong(KEY_PAUSED_AT, 0L);
                long pausedTotal = prefs().getLong(KEY_PAUSED_TOTAL, 0L);
                if (pausedAt > 0) pausedTotal += System.currentTimeMillis() - pausedAt;
                prefs().edit()
                    .putString(KEY_STATE, "recording")
                    .putLong(KEY_PAUSED_TOTAL, pausedTotal)
                    .remove(KEY_PAUSED_AT)
                    .apply();
                startForegroundWithNotification("Gravando trilha GPS");
                startLocationUpdates();
                break;
            }
            case ACTION_STOP:
            case ACTION_CANCEL: {
                // Os pontos persistem para o plugin ler (stop) ou são
                // apagados pelo plugin (cancel); aqui só encerra o serviço.
                stopLocationUpdates();
                releaseWakeLock();
                stopForeground(true);
                stopSelf();
                break;
            }
            default:
                break;
        }
        return START_STICKY;
    }

    private void startForegroundWithNotification(String text) {
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm != null) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, "Gravação de trilha GPS", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("Mostra que a trilha está sendo gravada em campo");
            nm.createNotificationChannel(channel);
        }
        Intent openApp = new Intent(this, MainActivity.class);
        openApp.setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent pending = PendingIntent.getActivity(
            this, 0, openApp,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        String name = prefs().getString(KEY_NAME, "");
        Notification notification = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(name != null && !name.isEmpty() ? name : "Aplicações BPA")
            .setContentText(text + " — toque para voltar ao mapa")
            .setSmallIcon(android.R.drawable.ic_menu_mylocation)
            .setOngoing(true)
            .setContentIntent(pending)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
        acquireWakeLock();
    }

    private void acquireWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) return;
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        if (pm == null) return;
        wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "AplicacoesBPA:TrilhaGPS");
        wakeLock.setReferenceCounted(false);
        wakeLock.acquire();
    }

    private void releaseWakeLock() {
        if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        wakeLock = null;
    }

    private void startLocationUpdates() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_FINE_LOCATION)
                != PackageManager.PERMISSION_GRANTED
            && ContextCompat.checkSelfPermission(this, Manifest.permission.ACCESS_COARSE_LOCATION)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        locationManager = (LocationManager) getSystemService(LOCATION_SERVICE);
        if (locationManager == null) return;
        try {
            locationManager.requestLocationUpdates(
                LocationManager.GPS_PROVIDER, 2000L, 1f, this);
        } catch (Exception ignored) {
        }
        try {
            locationManager.requestLocationUpdates(
                LocationManager.NETWORK_PROVIDER, 5000L, 5f, this);
        } catch (Exception ignored) {
        }
    }

    private void stopLocationUpdates() {
        if (locationManager != null) {
            try {
                locationManager.removeUpdates(this);
            } catch (Exception ignored) {
            }
        }
    }

    @Override
    public void onLocationChanged(Location location) {
        if (!"recording".equals(prefs().getString(KEY_STATE, ""))) return;
        double lat = location.getLatitude();
        double lng = location.getLongitude();
        float accuracy = location.hasAccuracy() ? location.getAccuracy() : 999f;
        if (lat == 0 && lng == 0) return;
        if (accuracy > 45f) return;

        try {
            JSONArray points = new JSONArray(prefs().getString(KEY_POINTS, "[]"));
            if (points.length() > 0) {
                JSONObject last = points.getJSONObject(points.length() - 1);
                double distM = haversineMeters(
                    last.getDouble("lat"), last.getDouble("lng"), lat, lng);
                long dtSec = Math.max(1L,
                    (System.currentTimeMillis() - last.optLong("time", System.currentTimeMillis())) / 1000L);
                double speedKmh = (distM / dtSec) * 3.6;
                if (distM < 1.0) return; // parado: sem tremida
                if (distM > 2000 || (distM > 250 && speedKmh > 140)) return; // salto anômalo
            }
            JSONObject point = new JSONObject();
            point.put("lat", lat);
            point.put("lng", lng);
            point.put("time", System.currentTimeMillis());
            point.put("accuracy", accuracy);
            points.put(point);
            prefs().edit().putString(KEY_POINTS, points.toString()).apply();
        } catch (JSONException ignored) {
        }
    }

    private static double haversineMeters(double lat1, double lng1, double lat2, double lng2) {
        double dLat = Math.toRadians(lat2 - lat1);
        double dLng = Math.toRadians(lng2 - lng1);
        double a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
            + Math.cos(Math.toRadians(lat1)) * Math.cos(Math.toRadians(lat2))
            * Math.sin(dLng / 2) * Math.sin(dLng / 2);
        return 2 * 6371000.0 * Math.asin(Math.min(1.0, Math.sqrt(a)));
    }

    @Override public void onStatusChanged(String provider, int status, Bundle extras) { }
    @Override public void onProviderEnabled(String provider) { }
    @Override public void onProviderDisabled(String provider) { }

    @Override
    public void onDestroy() {
        stopLocationUpdates();
        releaseWakeLock();
        super.onDestroy();
    }
}
