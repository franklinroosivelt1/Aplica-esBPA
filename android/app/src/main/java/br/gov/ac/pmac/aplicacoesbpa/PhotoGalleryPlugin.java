package br.gov.ac.pmac.aplicacoesbpa;

import android.Manifest;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.media.MediaScannerConnection;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.util.Base64;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

/**
 * Salva a foto georreferenciada na galeria PÚBLICA do aparelho (visível fora
 * do aplicativo, em Pictures/Aplicações BPA), sem abrir folha de
 * compartilhar. Compartilhar continua sendo só pelo botão Compartilhar.
 *
 * Android 10+ (API 29+): MediaStore com RELATIVE_PATH + IS_PENDING, sem
 * permissão de armazenamento. Android 8/9 (API 26-28): arquivo na pasta
 * pública Pictures/Aplicações BPA + media scan, exigindo
 * WRITE_EXTERNAL_STORAGE (declarada no manifest só até a API 28).
 */
@CapacitorPlugin(
    name = "PhotoGallery",
    permissions = { @Permission(strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }, alias = "storage") }
)
public class PhotoGalleryPlugin extends Plugin {

    private static final String ALBUM = "Aplicações BPA";

    @PluginMethod
    public void savePhoto(PluginCall call) {
        if (Build.VERSION.SDK_INT <= Build.VERSION_CODES.P
                && getPermissionState("storage") != PermissionState.GRANTED) {
            requestPermissionForAlias("storage", call, "storagePermissionCallback");
            return;
        }
        doSave(call);
    }

    @PermissionCallback
    private void storagePermissionCallback(PluginCall call) {
        if (getPermissionState("storage") == PermissionState.GRANTED) {
            doSave(call);
        } else {
            call.reject("Permissão de armazenamento negada: a foto não foi salva na galeria do aparelho.");
        }
    }

    private void doSave(PluginCall call) {
        String data = call.getString("data");
        String filename = sanitizeFilename(call.getString("filename", "FOTO_GEORREFERENCIADA.jpeg"));
        String mimeType = call.getString("mimeType", "image/jpeg");
        if (data == null || data.isEmpty()) {
            call.reject("Foto vazia: nada para salvar na galeria do aparelho.");
            return;
        }
        // Escrita em disco fora da thread principal para não travar a câmera
        // entre uma foto e outra.
        execute(() -> {
            try {
                byte[] bytes = Base64.decode(data, Base64.DEFAULT);
                JSObject result = new JSObject();
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    Uri uri = saveViaMediaStore(bytes, filename, mimeType);
                    result.put("uri", uri.toString());
                } else {
                    File file = saveToPublicPictures(bytes, filename, mimeType);
                    result.put("path", file.getAbsolutePath());
                    result.put("uri", Uri.fromFile(file).toString());
                }
                call.resolve(result);
            } catch (Exception e) {
                call.reject("Falha ao salvar na galeria do aparelho: " + e.getMessage(), e);
            }
        });
    }

    /** Android 10+: MediaStore Images, Pictures/Aplicações BPA, IS_PENDING. */
    private Uri saveViaMediaStore(byte[] bytes, String filename, String mimeType) throws IOException {
        Context context = getContext();
        ContentResolver resolver = context.getContentResolver();
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, filename);
        values.put(MediaStore.Images.Media.MIME_TYPE, mimeType);
        values.put(
            MediaStore.Images.Media.RELATIVE_PATH,
            Environment.DIRECTORY_PICTURES + File.separator + ALBUM
        );
        values.put(MediaStore.Images.Media.IS_PENDING, 1);

        Uri collection = MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY);
        Uri uri = resolver.insert(collection, values);
        if (uri == null) {
            throw new IOException("MediaStore recusou a criação da foto.");
        }
        try (OutputStream out = resolver.openOutputStream(uri)) {
            if (out == null) {
                throw new IOException("Não foi possível abrir a foto para escrita.");
            }
            out.write(bytes);
            out.flush();
        } catch (IOException | RuntimeException e) {
            // Não deixar item pendente/quebrado na galeria.
            try {
                resolver.delete(uri, null, null);
            } catch (RuntimeException ignored) {
                // A falha original é a que importa reportar.
            }
            throw e;
        }
        ContentValues done = new ContentValues();
        done.put(MediaStore.Images.Media.IS_PENDING, 0);
        resolver.update(uri, done, null, null);
        return uri;
    }

    /** Android 8/9: pasta pública Pictures/Aplicações BPA + media scan. */
    private File saveToPublicPictures(byte[] bytes, String filename, String mimeType) throws IOException {
        File pictures = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES);
        File albumDir = new File(pictures, ALBUM);
        if (!albumDir.exists() && !albumDir.mkdirs()) {
            throw new IOException("Não foi possível criar a pasta Pictures/" + ALBUM + ".");
        }
        File file = uniqueFile(albumDir, filename);
        try (FileOutputStream out = new FileOutputStream(file)) {
            out.write(bytes);
            out.flush();
        }
        // Torna a foto visível na galeria do aparelho imediatamente.
        MediaScannerConnection.scanFile(
            getContext(),
            new String[] { file.getAbsolutePath() },
            new String[] { mimeType },
            null
        );
        return file;
    }

    private File uniqueFile(File dir, String filename) {
        File file = new File(dir, filename);
        if (!file.exists()) return file;
        int dot = filename.lastIndexOf('.');
        String base = dot > 0 ? filename.substring(0, dot) : filename;
        String ext = dot > 0 ? filename.substring(dot) : "";
        for (int i = 1; ; i++) {
            file = new File(dir, base + "-" + i + ext);
            if (!file.exists()) return file;
        }
    }

    private String sanitizeFilename(String filename) {
        String name = filename == null ? "" : new File(filename).getName();
        name = name.replaceAll("[^A-Za-z0-9._-]", "_");
        if (name.isEmpty() || name.startsWith(".")) {
            name = "FOTO_GEORREFERENCIADA_" + System.currentTimeMillis() + ".jpeg";
        }
        if (!name.toLowerCase().endsWith(".jpg") && !name.toLowerCase().endsWith(".jpeg")) {
            name = name + ".jpeg";
        }
        return name;
    }
}
