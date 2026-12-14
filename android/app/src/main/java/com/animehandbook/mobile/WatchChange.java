package com.animehandbook.mobile;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class WatchChange {
  private WatchChange() {}

  static void validate(JSONObject patch) throws JSONException {
    patch.getLong("animeId");
    new JSONArray(patch.getString("watched"));
    patch.getString("updated");
    patch.getString("exported_at");
    String operation=patch.getString("operation");
    if ("none".equals(operation)) return;
    if (patch.getInt("index") < 0) throw new JSONException("Invalid event index");
    if ("delete".equals(operation)) return;
    if (!"add".equals(operation) && !"update".equals(operation)) throw new JSONException("Invalid watch change");
    patch.getJSONObject("event");
  }

  static void apply(JSONObject snapshot, JSONObject patch) throws JSONException {
    JSONObject tables=snapshot.getJSONObject("tables");
    JSONArray shows=tables.getJSONArray("anime");
    long id=patch.getLong("animeId");
    for(int i=0;i<shows.length();i++){
      JSONObject show=shows.getJSONObject(i);
      if(show.getLong("id")==id){
        show.put("watched_episodes",patch.getString("watched"));
        show.put("updated_at",patch.getString("updated"));
        break;
      }
    }
    JSONArray events=tables.getJSONArray("events");
    int index=patch.getInt("index");
    switch(patch.getString("operation")){
      case "add": events.put(patch.getJSONObject("event")); break;
      case "update": events.put(index,patch.getJSONObject("event")); break;
      case "delete": events.remove(index); break;
    }
    snapshot.put("exported_at",patch.getString("exported_at"));
  }
}
