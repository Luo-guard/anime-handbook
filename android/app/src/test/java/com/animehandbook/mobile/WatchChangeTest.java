package com.animehandbook.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.assertEquals;

public class WatchChangeTest {
  @Test public void replaysAddPartialUndoAndDeleteInOrder() throws Exception {
    JSONObject tables=new JSONObject().put("anime",new JSONArray().put(new JSONObject().put("id",42)))
      .put("events",new JSONArray().put(new JSONObject().put("content","note")));
    JSONObject snapshot=new JSONObject().put("tables",tables);
    JSONObject event=new JSONObject().put("record_uid","test-record").put("episodes","[1,2]");
    JSONObject patch=new JSONObject().put("animeId",42).put("updated","today").put("exported_at","now")
      .put("index",1).put("operation","add").put("event",event).put("watched","[1,2]");
    WatchChange.validate(patch);
    WatchChange.apply(snapshot,patch);
    assertEquals("test-record",tables.getJSONArray("events").getJSONObject(1).getString("record_uid"));
    patch.put("operation","update").put("watched","[1]").put("event",new JSONObject(event.toString()).put("episodes","[1]"));
    WatchChange.apply(snapshot,patch);
    assertEquals("[1]",tables.getJSONArray("events").getJSONObject(1).getString("episodes"));
    WatchChange.apply(snapshot,patch.put("operation","delete").put("watched","[]"));
    assertEquals(1,tables.getJSONArray("events").length());
    assertEquals("note",tables.getJSONArray("events").getJSONObject(0).getString("content"));
    assertEquals("[]",tables.getJSONArray("anime").getJSONObject(0).getString("watched_episodes"));
  }
}
