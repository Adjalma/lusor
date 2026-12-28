package com.lusor.agent;

import android.net.Credentials;
import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.os.Process;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Android abstract-namespace Unix socket listener ({@link LocalServerSocket}).
 *
 * Verifies peer UID credentials on every accepted connection so only the same UID
 * (for example {@code shell} via {@code adb forward}) or {@code root} can talk to
 * the resident daemon.
 */
final class AndroidLocalListener implements LocalDaemon.Listener {

    private final LocalServerSocket server;
    private final int myUid;

    AndroidLocalListener(String socketName) throws IOException {
        LocalDaemon.validateSocketName(socketName);
        this.server = new LocalServerSocket(socketName);
        this.myUid = Process.myUid();
    }

    @Override
    public LocalDaemon.ClientChannel accept() throws IOException {
        while (true) {
            LocalSocket socket = server.accept();
            if (socket == null) {
                return null;
            }
            if (!isAuthorizedPeer(socket)) {
                try {
                    socket.close();
                } catch (Throwable ignored) {
                }
                continue;
            }
            return new LocalSocketChannel(socket);
        }
    }

    private boolean isAuthorizedPeer(LocalSocket socket) {
        try {
            Credentials creds = socket.getPeerCredentials();
            if (creds == null) return false;
            int peerUid = creds.getUid();
            // INVARIANT: accept only same-UID (e.g. adb shell) or root peers on the abstract socket.
            if (peerUid == myUid || peerUid == 0) {
                return true;
            }
            EngineLog.log("rejected unauthorized local socket peer uid=" + peerUid);
            return false;
        } catch (Throwable t) {
            EngineLog.log("failed to inspect peer credentials: " + t.getMessage());
            return false;
        }
    }

    @Override
    public void close() throws IOException {
        server.close();
    }

    private static final class LocalSocketChannel implements LocalDaemon.ClientChannel {
        private final LocalSocket socket;

        LocalSocketChannel(LocalSocket socket) {
            this.socket = socket;
        }

        @Override
        public InputStream inputStream() throws IOException {
            return socket.getInputStream();
        }

        @Override
        public OutputStream outputStream() throws IOException {
            return socket.getOutputStream();
        }

        @Override
        public void setReadTimeoutMs(int timeoutMs) throws IOException {
            socket.setSoTimeout(timeoutMs);
        }

        @Override
        public void close() throws IOException {
            socket.close();
        }
    }
}
