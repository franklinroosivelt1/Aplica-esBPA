package br.gov.ac.pmac.aplicacoesbpa;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import androidx.core.app.ActivityCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // Plugin local: foto capturada salva direto na galeria pública do
        // aparelho (MediaStore), sem folha de compartilhar.
        registerPlugin(PhotoGalleryPlugin.class);
        // Plugin local: trilha GPS em primeiro plano (tela bloqueada).
        registerPlugin(TrackRecorderPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        requestFieldPermissions();
    }

    /**
     * Câmera (Foto Georreferenciada/Fotos em PDF) e localização (Mapas e
     * carimbo da foto) são pedidas na abertura para a WebView conseguir usar
     * getUserMedia/geolocalização quando o módulo for aberto. Negar não
     * fecha o app: os módulos avisam e o restante continua funcionando.
     */
    private void requestFieldPermissions() {
        // Notificação persistente da gravação de trilha (Android 13+).
        String[] wanted = Build.VERSION.SDK_INT >= 33
            ? new String[] {
                Manifest.permission.CAMERA,
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
                Manifest.permission.POST_NOTIFICATIONS,
            }
            : new String[] {
                Manifest.permission.CAMERA,
                Manifest.permission.ACCESS_FINE_LOCATION,
                Manifest.permission.ACCESS_COARSE_LOCATION,
            };
        List<String> missing = new ArrayList<>();
        for (String permission : wanted) {
            if (ContextCompat.checkSelfPermission(this, permission) != PackageManager.PERMISSION_GRANTED) {
                missing.add(permission);
            }
        }
        if (!missing.isEmpty()) {
            ActivityCompat.requestPermissions(this, missing.toArray(new String[0]), 1001);
        }
    }
}
