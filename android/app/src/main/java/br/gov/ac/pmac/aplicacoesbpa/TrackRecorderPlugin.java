package br.gov.ac.pmac.aplicacoesbpa;

import android.content.Context;
import android.content.SharedPreferences;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONException;

/**
 * Ponte JS do serviço de trilha em primeiro plano
 * (TrackRecordingService): iniciar/pausar/continuar/parar/cancelar e ler
 * os pontos coletados — inclusive os gravados com a tela bloqueada.
 */
@CapacitorPlugin(name = "TrackRecorder")
public class TrackRecorderPlugin extends Plugin {

    private SharedPreferences prefs() {
        return getContext().getSharedPreferences(
            TrackRecordingService.PREFS, Context.MODE_PRIVATE);
    }

    private JSObject stateObject() {
        SharedPreferences p = prefs();
        JSObject result = new JSObject();
        result.put("state", p.getString(TrackRecordingService.KEY_STATE, "idle"));
        result.put("name", p.getString(TrackRecordingService.KEY_NAME, ""));
        result.put("startTime", p.getLong(TrackRecordingService.KEY_START, 0L));
        result.put("pausedTotalMs", p.getLong(TrackRecordingService.KEY_PAUSED_TOTAL, 0L));
        long pausedAt = p.getLong(TrackRecordingService.KEY_PAUSED_AT, 0L);
        if (pausedAt > 0) result.put("pausedAt", pausedAt);
        try {
            result.put("points", new JSArray(p.getString(TrackRecordingService.KEY_POINTS, "[]")));
        } catch (JSONException e) {
            result.put("points", new JSArray());
        }
        return result;
    }

    private void clearState() {
        prefs().edit().clear().apply();
    }

    @PluginMethod
    public void start(PluginCall call) {
        String name = call.getString("name", "");
        TrackRecordingService.sendAction(
            getContext(), TrackRecordingService.ACTION_START, name);
        call.resolve(stateObject());
    }

    @PluginMethod
    public void pause(PluginCall call) {
        TrackRecordingService.sendAction(
            getContext(), TrackRecordingService.ACTION_PAUSE, null);
        call.resolve(stateObject());
    }

    @PluginMethod
    public void resume(PluginCall call) {
        TrackRecordingService.sendAction(
            getContext(), TrackRecordingService.ACTION_RESUME, null);
        call.resolve(stateObject());
    }

    /** Para o serviço e devolve os pontos para a tela salvar a trilha. */
    @PluginMethod
    public void stop(PluginCall call) {
        JSObject result = stateObject();
        TrackRecordingService.sendAction(
            getContext(), TrackRecordingService.ACTION_STOP, null);
        clearState();
        call.resolve(result);
    }

    /** Para o serviço e descarta os pontos. */
    @PluginMethod
    public void cancel(PluginCall call) {
        TrackRecordingService.sendAction(
            getContext(), TrackRecordingService.ACTION_CANCEL, null);
        clearState();
        JSObject result = new JSObject();
        result.put("state", "idle");
        result.put("points", new JSArray());
        call.resolve(result);
    }

    @PluginMethod
    public void getState(PluginCall call) {
        call.resolve(stateObject());
    }
}
