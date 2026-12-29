package com.animehandbook.mobile;

import java.net.ServerSocket;
import java.net.Socket;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class PcDiscoveryTest {
  @Test public void verifiesServiceAndRejectsStaleOrUnrelatedResponses() throws Exception {
    InetAddress loopback = InetAddress.getByName("127.0.0.1");
    ServerSocket server = new ServerSocket(0, 2, loopback);
    Thread thread = new Thread(() -> {
      try {
        for (int i = 0; i < 2; i++) {
          try (Socket client = server.accept()) {
            client.setSoTimeout(3000);
            BufferedReader in = new BufferedReader(new InputStreamReader(client.getInputStream(), StandardCharsets.US_ASCII));
            String line = in.readLine();
            while (!in.readLine().isEmpty()) {}
            String body = line.startsWith("GET /paired/api/sync-status ") ?
                "{\"ok\":true,\"status\":{}}" : "{\"ok\":true}";
            String response = "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: "+body.length()+"\r\n\r\n"+body;
            client.getOutputStream().write(response.getBytes(StandardCharsets.US_ASCII));
          }
        }
      } catch (java.io.IOException e) {
        if (!server.isClosed()) throw new AssertionError(e);
      }
    });
    thread.start();
    String url = "http://127.0.0.1:" + server.getLocalPort() + "/paired/";
    String msg = new JSONObject().put("app","anime-handbook").put("token","paired")
        .put("urls",new JSONObject().put("lan",url)).toString();
    try {
      assertEquals(url, new JSONObject(PcDiscovery.parse(msg,loopback)).getString("url"));
      assertEquals("",PcDiscovery.parse(msg.replace("paired","invalid"),loopback));
      assertEquals("",PcDiscovery.parse(msg,InetAddress.getByName("127.0.0.2")));
      assertEquals("",PcDiscovery.parse("{}",loopback));
    } finally { server.close();thread.join(3000); }
    assertEquals("",PcDiscovery.parse(msg,loopback));
  }
}
