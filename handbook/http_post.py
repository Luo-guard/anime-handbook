"""Post route controller; transport and errors live on RequestHandler."""
from __future__ import annotations
from .http_context import (VideoLinks, _desktop, background_stem, base64, json, normalize_background_bytes, normalize_jump, re, safe_asset_id, save_collection, secrets, time, urlparse)
from pathlib import Path

from .http_support import validate_command_body
from .assets import replace_background_bytes
from .common import MAX_DETAIL_LINKS, MAX_SCREENSHOT_BODY_BYTES
from .link_rules import RuleFetchError, cache_path, payload as rules_payload, refresh as refresh_rules
from . import offline_config
from . import screenshots as screenshot_tools
from . import detail_wallpapers
from . import danmaku as danmaku_tools
from . import playback_rules, playback_stream, xifan_preview
from .offline_service import OfflineError, OfflineService, web_resolver



class PostRoutes:
    def do_POST(self) -> None:  # noqa: N802
        path = urlparse(self.path).path
        try:
            # 4K 截图的 base64 会超过通用 12MB，只给截图入口放宽。
            body = (
                self.read_json(MAX_SCREENSHOT_BODY_BYTES)
                if path == "/api/offline/screenshot" else self.read_json()
            )
            validate_command_body(path, body)
            if path in ("/api/app-media/cast", "/api/app-media/online"):
                from . import app_cast
                xifan_preview.require_local(self)
                if self.headers.get("Origin") != f"http://{self.headers.get('Host')}":
                    self.send_error_json(403, "仅允许从手账开启投屏")
                    return
                if path.endswith("/online"):
                    self.send_json(app_cast.online_source(body.get("url")))
                else:
                    self.send_json(app_cast.exchange(body))
                return
            elif path == playback_rules.PREFIX + "rules":
                xifan_preview.require_local(self)
                origin = self.headers.get("Origin")
                if origin and origin != f"http://{self.headers.get('Host')}":
                    self.send_error_json(403, "只能在手账页面管理播放规则")
                    return
                self.send_json(playback_rules.change_rule(
                    body.get("id"), body.get("action"), name=body.get("name"), config=body.get("config"),
                ))
                return
            write_exempt_paths = {
                "/api/profiles",
                "/api/profiles/activate",
                "/api/sharing/configure",
                "/api/sharing/load",
                "/api/sharing/resident-profiles",
                "/api/sharing/auto-publish",
                "/api/sharing/device-request",
                "/api/sharing/import-device-request",
                "/api/sharing/approve-device",
                "/api/webdav/configure",
                "/api/webdav/test",
                "/api/webdav/sync",
                # 规则仓库缓存是全局文件，与当前账号能否写入收藏无关。
                "/api/link-rules/refresh",
                # 离线设置是本机配置（盘符、下载器端口），不写收藏数据。
                "/api/offline/settings",
                # 截图写的是本机图片库目录，同样是本机文件。
                "/api/offline/screenshot",
                "/api/offline/screenshot/delete",
                "/api/offline/screenshot/delete-batch",
                # 弹幕代理只是转发查询，不改动任何收藏数据。
                "/api/danmaku/proxy",
            }
            if path not in write_exempt_paths:
                self.require_write_access()
            if path == "/api/link-rules/refresh":
                try:
                    document = refresh_rules(cache_path(self.database.asset_root))
                except RuleFetchError as error:
                    self.send_json({"ok": False, "error": str(error), "items": [], "limit": MAX_DETAIL_LINKS}, 502)
                    return
                self.send_json(rules_payload(document, MAX_DETAIL_LINKS))
            elif match := detail_wallpapers.ROUTE.fullmatch(path):
                self.send_json(detail_wallpapers.change_wallpaper(
                    self.database, int(match[1]), body, allow_gallery=not hasattr(self, "services"),
                ))
            elif path == "/api/offline/settings":
                config = offline_config.save_settings(self.database.asset_root, body)
                self.send_json({
                    "ok": True,
                    "config": config,
                    "paths": offline_config.resolved(config),
                    "writable": offline_config.ensure_dirs(config),
                })
            elif path == "/api/offline/mobile-token/reset":
                # 链接不小心发出去了：换口令，旧的立刻 403。
                from . import mobile_gallery

                mobile_gallery.reset_token(self.database.asset_root)
                data = mobile_gallery.status(self.database.asset_root)
                self.send_json({
                    "ok": True,
                    "mode": data.get("mode"),
                    "links": data.get("links") or [],
                    "message": "",
                })
            elif path == "/api/offline/scenes":
                from . import scenes
                xifan_preview.require_local(self)
                if self.headers.get("Origin") != f"http://{self.headers.get('Host')}":
                    raise PermissionError("请从本机手账管理名场面")
                self.send_json(scenes.handle(self.database, body))
            elif path == "/api/offline/screenshot":
                self.send_json(screenshot_tools.save_png(
                    self.database.asset_root,
                    anime=str(body.get("anime") or ""),
                    episode=str(body.get("episode") or ""),
                    seconds=body.get("seconds") or 0,
                    data_url=str(body.get("data") or ""),
                ))
            elif path == "/api/offline/screenshot/delete":
                self.send_json(screenshot_tools.delete_image(
                    self.database.asset_root,
                    str(body.get("relative") or ""),
                ))
            elif path == "/api/offline/screenshot/delete-batch":
                self.send_json(screenshot_tools.delete_images(
                    self.database.asset_root,
                    body.get("relatives") or [],
                ))
            elif path == "/api/offline/download":
                service = OfflineService(self.database)
                self.send_json(service.download(
                    anime_id=int(body.get("anime_id") or 0),
                    torrent_url=str(body.get("torrent_url") or ""),
                    title=str(body.get("title") or ""),
                    episode_key=str(body.get("episode_key") or ""),
                    group_name=str(body.get("group_name") or ""),
                    resolution=str(body.get("resolution") or ""),
                    codec=str(body.get("codec") or ""),
                ))
            elif path == "/api/quick-record/open":
                # 主界面里的入口：同样弹独立窗口，而不是页面内对话框
                if not _desktop().trigger_quick_record():
                    raise OfflineError("无法启动独立写记录窗口")
                from .global_hotkey import LAST_SPAWN

                self.send_json({"ok": True, "spawn": dict(LAST_SPAWN)})
            elif path == "/api/offline/torrent/preview":
                # 磁力/种子先暂停加入，拿到文件树让用户挑
                service = OfflineService(self.database)
                self.send_json(service.preview_torrent(
                    torrent_url=str(body.get("torrent_url") or ""),
                ))
            elif path == "/api/offline/torrent/discard":
                # 用户取消挑文件：清掉刚才暂停加入的种子
                service = OfflineService(self.database)
                self.send_json(service.discard_preview(
                    torrent_hash=str(body.get("hash") or ""),
                    preview_tag=str(body.get("preview_tag") or ""),
                ))
            elif path == "/api/offline/torrent/commit":
                # 按选中的文件设优先级并开始下载
                service = OfflineService(self.database)
                files = body.get("files")
                if not isinstance(files, list):
                    raise ValueError("没有选中任何文件")
                self.send_json(service.commit_torrent(
                    anime_id=int(body.get("anime_id") or 0),
                    torrent_hash=str(body.get("hash") or ""),
                    preview_tag=str(body.get("preview_tag") or ""),
                    files=[int(value) for value in files],
                    title=str(body.get("title") or ""),
                    episode_key=str(body.get("episode_key") or ""),
                    group_name=str(body.get("group_name") or ""),
                    resolution=str(body.get("resolution") or ""),
                    codec=str(body.get("codec") or ""),
                ))
            elif path == "/api/offline/probe":
                # 下载前估大小：直链看 Content-Length，HLS 读 m3u8 估算。
                from . import media_probe

                targets = body.get("items")
                if not isinstance(targets, list):
                    targets = [body]
                if len(targets) > 30:
                    raise ValueError("一次最多估 30 条")
                results = []
                for item in targets:
                    item = item if isinstance(item, dict) else {}
                    results.append(media_probe.probe(
                        str(item.get("url") or ""),
                        str(item.get("kind") or ""),
                        item.get("headers") if isinstance(item.get("headers"), dict) else None,
                    ))
                self.send_json({"ok": True, "items": results,
                                "total": sum(int(r.get("bytes") or 0) for r in results)})
            elif path == "/api/offline/web-download":
                # 播放器刚解析出来的地址只在内存里，凭令牌取回，和正在播的是同一份。
                playback = playback_stream.lookup(str(body.get("token") or ""))
                if playback is None:
                    raise ValueError("播放地址已过期，请重新播放后再点「下载」")
                media_url, media_kind = playback_stream.main_resource(playback)
                ref = body.get("ref") if isinstance(body.get("ref"), dict) else None
                self.send_json(OfflineService(self.database).download_web(
                    anime_id=int(body.get("anime_id") or 0),
                    url=media_url,
                    kind=media_kind,
                    headers=playback.headers,
                    episode_key=str(body.get("episode_key") or ""),
                    title=str(body.get("title") or ""),
                    group_name=str(body.get("group_name") or ""),
                    ref=ref,
                ))
            elif path == "/api/offline/web-download-batch":
                # 批量选集：先入队，再由后台线程一集一集解析 + 下载。
                rule_id = str(body.get("rule") or "").strip()
                if not rule_id:
                    raise ValueError("缺少播放规则")
                rule = playback_rules.installed_rule(rule_id)
                catalogue_id = str(body.get("catalogue") or "").strip()
                source_id = str(body.get("source") or "").strip()
                items = body.get("items")
                if not isinstance(items, list) or not items:
                    raise ValueError("没有选中任何一集")
                if len(items) > 60:
                    raise ValueError("一次最多下载 60 集")

                def resolve(episode_id: str):
                    # 用和播放完全相同的一条路径解析，避免「下到的不是播的那条」。
                    issued = playback_rules.play(rule_id, rule, catalogue_id, source_id, str(episode_id))
                    token = str(issued.get("url") or "").split("/stream/", 1)[-1].split("/")[0]
                    playback = playback_stream.lookup(token)
                    if playback is None:
                        raise OfflineError("这一集的解析结果已失效，请重试")
                    url, kind = playback_stream.main_resource(playback)
                    return url, kind, playback.headers

                enriched = []
                for item in items:
                    if not isinstance(item, dict):
                        raise ValueError("选集内容无效，请重新选择")
                    episode_id = str(item.get("episode_id") or "")
                    ref: dict[str, Any] = {}
                    if episode_id:
                        ref = {
                            "rule": rule_id,
                            "catalogue": catalogue_id,
                            "source": source_id,
                            "episode": episode_id,
                        }
                    enriched.append({**item, "ref": ref})
                self.send_json(OfflineService(self.database).download_web_batch(
                    anime_id=int(body.get("anime_id") or 0),
                    items=enriched,
                    resolve=resolve,
                    title=str(body.get("title") or ""),
                    group_name=str(body.get("group_name") or ""),
                ))
            elif path == "/api/offline/web-retry":
                # 失败集原地重试：任务里存了「规则 + 片源 + 线路 + 集 ID」，重新解析一次即可。
                service = OfflineService(self.database)
                self.send_json(service.retry_web(int(body.get("media_id") or 0)))
            elif path == "/api/offline/web-retry-batch":
                # 整批重试：把这一部所有失败的网站任务重新排队（串行下载，不并发轰炸源站）。
                service = OfflineService(self.database)

                def resolve_item(item):
                    return web_resolver(item["ref"])(str(item.get("episode_id") or ""))

                self.send_json(service.retry_web_batch(int(body.get("anime_id") or 0), resolve_item))
            elif path == "/api/offline/resume":
                anime_id = int(body.get("anime_id") or 0)
                episode_key = str(body.get("episode_key") or "")
                if anime_id <= 0 or not episode_key:
                    raise ValueError("缺少番剧或集数")
                OfflineService(self.database).store.set_resume(
                    anime_id, episode_key, int(body.get("resume_ms") or 0)
                )
                self.send_json({"ok": True})
            elif path == "/api/offline/subscribe":
                service = OfflineService(self.database)
                if body.get("id") and "policy" in body:
                    self.send_json(service.set_policy(int(body["id"]), body["policy"]))
                elif body.get("id") and "resource_first" in body:
                    self.send_json(service.set_resource_first(int(body["id"]), body["resource_first"]))
                elif body.get("id") and not str(body.get("keyword") or "").strip():
                    # 只带 id 表示改已有订阅的开关，不新增记录。
                    updated = service.store.set_subscription_enabled(
                        int(body.get("id") or 0), body.get("enabled") is not False
                    )
                    if not updated:
                        raise ValueError("订阅不存在")
                    self.send_json({"ok": True, "subscription": updated})
                else:
                    self.send_json(service.subscribe(
                        anime_id=int(body.get("anime_id") or 0),
                        keyword=str(body.get("keyword") or ""),
                        group_name=str(body.get("group_name") or ""),
                        enabled=body.get("enabled") is not False,
                    ))
            elif path == "/api/offline/unsubscribe":
                self.send_json(OfflineService(self.database).unsubscribe(int(body.get("id") or 0)))
            elif path == "/api/offline/check":
                self.send_json(OfflineService(self.database).check_subscriptions(
                    force=bool(body.get("force")),
                    sub_id=int(body["sub_id"] or 0) if "sub_id" in body else None,
                ))
            elif path == "/api/offline/migrate":
                self.send_json(OfflineService(self.database).migrate_media_root(
                    str(body.get("target") or ""),
                    delete_source=bool(body.get("delete_source")),
                ))
            elif path == "/api/offline/clear-history":
                self.send_json(OfflineService(self.database).clear_history(
                    int(body.get("anime_id") or 0), body.get("ids")))
            elif path == "/api/offline/repair-subtitle":
                self.send_json(OfflineService(self.database).repair_subtitle(int(body.get("file_id") or 0)))
            elif path == "/api/offline/retry":
                self.send_json(OfflineService(self.database).retry_archive(
                    int(body.get("media_id") or 0)
                ))
            elif path == "/api/offline/task":
                self.send_json(OfflineService(self.database).task_action(
                    int(body.get("media_id") or 0), str(body.get("action") or "")
                ))
            elif path == "/api/offline/delete":
                service = OfflineService(self.database)
                mode = str(body.get("mode") or "task")
                if mode == "file":
                    self.send_json(service.delete_episode_file(
                        int(body.get("anime_id") or 0), str(body.get("episode_key") or "")
                    ))
                elif mode == "files":
                    keys = body.get("episode_keys")
                    if not isinstance(keys, list):
                        raise ValueError("缺少要删除的集数")
                    self.send_json(service.delete_episode_files(
                        int(body.get("anime_id") or 0), [str(key) for key in keys]
                    ))
                elif mode in ("task", "task_files"):
                    self.send_json(service.delete_job(
                        int(body.get("media_id") or 0),
                        delete_files=(mode == "task_files"),
                        keep_files=(mode == "task"),
                    ))
                else:
                    raise ValueError("删除方式无效")
            elif path == "/api/danmaku/proxy":
                if "video_url" in body:
                    result = danmaku_tools.fetch_video_danmaku(body["video_url"])
                    self.send_json({"ok": True, **result})
                    return
                # 弹弹play 兼容 API 转发。凭证由浏览器本机带过来，不写进数据库，
                # 也就不会进整库快照或云同步；后端只负责签名与系统代理回退。
                text = danmaku_tools.fetch_upstream(
                    str(body.get("base") or ""),
                    str(body.get("path") or ""),
                    app_id=str(body.get("app_id") or ""),
                    app_secret=str(body.get("app_secret") or ""),
                )
                self.send_json({"ok": True, "text": text})
            elif path == "/api/jump-history":
                if str(body.get("action") or "") == "clear":
                    self.database.clear_jumps()
                    self.send_json({"ok": True, "items": []})
                else:
                    self.send_json({"ok": True, "items": self.database.record_jump(normalize_jump(body))})
            elif path == "/api/video-links":
                self.send_json({"ok": True, "items": VideoLinks(self.database).update(body)})
            elif path == "/api/profiles":
                profile = self.profiles.create(
                    str(body.get("name") or ""),
                    str(body.get("kazumi_path") or ""),
                )
                self.send_json({"ok": True, "profile": profile, "profiles": self.profiles.list_profiles()}, 201)
            elif path == "/api/collection-status":
                if self.database.get_settings().get("kazumi_read_only"):
                    raise PermissionError("已开启只读 Kazumi 数据，先到设置中关闭后再修改收藏")
                anime_id = int(body.get("anime_id", 0))
                if anime_id <= 0:
                    raise ValueError("番剧条目 ID 无效")
                status = body.get("status")
                if type(status) is not int or status not in range(1, 6):
                    raise ValueError("收藏状态无效")
                anime, cleanup = OfflineService(self.database).collection_change(
                    anime_id, lambda: self.database.change_collection_status(anime_id, status)
                )
                if anime is None:
                    subject = self.sync.fetch_bgm(anime_id)
                    if int(subject.get("id") or 0) != anime_id:
                        raise ValueError("资料来源返回的番剧 ID 不匹配")
                    with self.database.transaction():
                        anime = save_collection(self.database, subject, status)
                        if anime.get("episode_count") is None:
                            rating=subject.get("rating") or {}
                            self.database.update_bgm_metadata(anime_id, episode_count=int(subject.get("total_episodes") or subject.get("eps") or 0), rating_score=rating.get("score"), rating_rank=rating.get("rank"), rating_total=rating.get("total"), rating_synced=True)
                self.send_json({"ok": True, "media_cleanup": cleanup, "anime": self.database.get_anime(anime_id), "animes": self.database.list_anime(), "stats": self.database.stats()})
            elif path == "/api/profiles/activate":
                profile = _desktop().activate_profile(str(body.get("profile_id") or ""))
                self._profile_snapshot = _desktop().service_snapshot()
                self.send_json({
                    "ok": True,
                    "profile": profile,
                    "active_profile": profile,
                    "profiles": self.profiles.list_profiles(),
                    "settings": self.database.get_settings(),
                    "animes": self.database.list_anime(),
                    "ranking_boards": self.database.list_ranking_boards(),
                    "ranking_templates": self.database.list_ranking_templates(),
                    "stats": self.database.stats(),
                })
            elif path == "/api/sharing/configure":
                self.send_json({"ok": True, "sharing": self.sharing.configure(str(body.get("shared_folder") or ""))})
            elif path == "/api/sharing/publish":
                profile_id = str(body.get("profile_id") or self.profiles.profile().get("id"))
                if profile_id != str(self.profiles.profile().get("id")):
                    raise ValueError("只能发布当前已打开的手账账号")
                self.send_json({"ok": True, "snapshot": self.sharing.publish(profile_id, self.database)})
            elif path == "/api/sharing/load":
                loaded = self.sharing.load(str(body.get("profile_id") or ""))
                self.send_json({"ok": True, **loaded, "profiles": self.profiles.list_profiles()})
            elif path == "/api/sharing/resident-profiles":
                self.send_json({"ok": True, "sharing": self.sharing.set_resident_profiles(body.get("profile_ids"))})
            elif path == "/api/sharing/auto-publish":
                self.send_json({"ok": True, "sharing": self.sharing.set_auto_publish(body.get("enabled"))})
            elif path == "/api/sharing/device-request":
                request = self.sharing.request_device(str(body.get("device_id") or ""), str(body.get("device_name") or ""))
                self.send_json({"ok": True, "request": request}, 201)
            elif path == "/api/sharing/import-device-request":
                request = self.sharing.import_device_request(body.get("request"))
                self.send_json({"ok": True, "request": request}, 201)
            elif path == "/api/sharing/approve-device":
                approval = self.sharing.approve_device(str(body.get("device_id") or ""))
                self.send_json({"ok": True, "approval": approval})
            elif path == "/api/webdav/configure":
                self.send_json({"ok": True, "webdav": self.webdav.configure(
                    url=body.get("url"), username=body.get("username"), password=body.get("password"),
                    account_id=body.get("account_id"), auto_sync=body.get("auto_sync"),
                )})
            elif path == "/api/webdav/test":
                self.send_json(self.webdav.test())
            elif path == "/api/webdav/sync":
                result = self.webdav.sync(self.database, resolution=str(body.get("resolution") or ""), conflict_token=str(body.get("conflict_token") or ""))
                if result.get("conflict"):
                    self.send_json(result)
                else:
                    self.send_json({**result, "webdav": self.webdav.status(), "settings": self.database.get_settings(), "animes": self.database.list_anime(), "custom_collections": self.database.list_custom_collections(), "ranking_boards": self.database.list_ranking_boards(), "ranking_templates": self.database.list_ranking_templates(), "stats": self.database.stats()})
            elif path == "/api/background":
                raw = str(body.get("data") or "")
                match = re.fullmatch(r"data:(image/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)", raw)
                if not match:
                    raise ValueError("请选择 PNG、JPG 或 WebP 图片")
                image = base64.b64decode(match.group(2), validate=True)
                if len(image) > 8 * 1024 * 1024:
                    raise ValueError("背景图片不能超过 8 MB")
                extension = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[match.group(1)]
                # Some Windows/phone image pickers expose HEIC files with a .jpg
                # name and image/jpeg MIME type. Browsers cannot render those bytes,
                # so normalize them to a real JPEG before persisting the profile.
                image, normalized_extension = normalize_background_bytes(image)
                extension = normalized_extension or extension
                self.background_root.mkdir(parents=True, exist_ok=True)
                theme_id = safe_asset_id(body.get("profile_id"), "default")
                account_id = safe_asset_id(body.get("account_id"), str(self.profiles.profile().get("id") or "local"))
                stem = background_stem(account_id, theme_id)
                replace_background_bytes(self.background_root, stem, extension, image)
                version = int(time.time() * 1000)
                if body.get("defer_settings") is not True:
                    self.database.set_setting("custom_background_enabled", True)
                    self.database.set_setting("custom_background_version", version)
                self.send_json({"ok": True, "version": version, "settings": self.database.get_settings()})
            elif path == "/api/record-images/from-path":
                # 剪贴板里只给了本地文件路径（QQ 截图常见）时，让本机自己把图读进来。
                # 只接受图片扩展名、必须存在、小于 8 MB；不递归、不跟随目录。
                raw = str(body.get("path") or "").strip()
                candidate = Path(raw)
                if not raw or not candidate.is_absolute():
                    raise ValueError("需要一个绝对路径")
                if candidate.suffix.lower() not in {".png", ".jpg", ".jpeg", ".webp", ".bmp"}:
                    raise ValueError("只接受 PNG、JPG、WebP、BMP 图片")
                if not candidate.is_file():
                    raise ValueError("这个文件已经不在原处了")
                if candidate.stat().st_size > 8 * 1024 * 1024:
                    raise ValueError("记录图片不能超过 8 MB")
                image = candidate.read_bytes()
                image, extension = normalize_background_bytes(image)
                self.record_image_root.mkdir(parents=True, exist_ok=True)
                filename = f"record-{int(time.time() * 1000)}-{secrets.token_hex(5)}.{extension or 'png'}"
                (self.record_image_root / filename).write_bytes(image)
                self.send_json({"ok": True, "url": f"/api/record-images/{filename}"}, 201)
            elif path == "/api/record-images":
                raw = str(body.get("data") or "")
                match = re.fullmatch(
                    r"data:(image/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)", raw
                )
                if not match:
                    raise ValueError("请选择 PNG、JPG 或 WebP 图片")
                image = base64.b64decode(match.group(2), validate=True)
                if len(image) > 8 * 1024 * 1024:
                    raise ValueError("记录图片不能超过 8 MB")
                extension = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}[match.group(1)]
                image, normalized_extension = normalize_background_bytes(image)
                extension = normalized_extension or extension
                self.record_image_root.mkdir(parents=True, exist_ok=True)
                filename = f"record-{int(time.time() * 1000)}-{secrets.token_hex(5)}.{extension}"
                (self.record_image_root / filename).write_bytes(image)
                self.send_json({"ok": True, "url": f"/api/record-images/{filename}"}, 201)
            elif path == "/api/sync":
                started = self.sync.start_background(
                    enrich_all=bool(body.get("refresh_all", False))
                )
                self.send_json(
                    {
                        "ok": started,
                        "message": (
                            "同步已开始" if started else "同步正在进行"
                        ),
                    },
                    202 if started else 409,
                )
            elif path == "/api/custom-collections":
                collection = self.database.create_custom_collection(
                    str(body.get("name") or ""),
                    body.get("kazumi_category"),
                )
                self.send_json(
                    {
                        "ok": True,
                        "collection": collection,
                        "custom_collections": self.database.list_custom_collections(),
                        "stats": self.database.stats(),
                        "animes": self.database.list_anime(),
                    },
                    201,
                )
            elif path.startswith("/api/custom-collections/") and path.endswith(
                "/items"
            ):
                collection_id = int(path.split("/")[3])
                anime_id = int(body.get("anime_id") or 0)
                anime, cleanup = OfflineService(self.database).collection_change(
                    anime_id, lambda: self.database.add_to_custom_collection(collection_id, anime_id)
                )
                self.send_json(
                    {
                        "ok": True, "media_cleanup": cleanup,
                        "anime": anime,
                        "custom_collections": self.database.list_custom_collections(),
                        "stats": self.database.stats(),
                    }
                )
            elif path == "/api/episode-scores/remove":
                from . import episode_scores
                anime_id = episode_scores.remove(self.database, body)
                self.send_json({"ok": True, "records": self.database.list_anime_detail_records(anime_id)})
            elif path == "/api/episode-scores":
                from . import episode_scores
                self.send_json({"ok": True, "count": episode_scores.assign(self.database, body.get("changes"))})
            elif path == "/api/notes":
                anime_id = body.get("anime_id")
                result = self.database.add_note(
                    str(body.get("content") or ""),
                    int(anime_id) if anime_id else None,
                    str(body.get("theme") or "other"),
                    themes=[str(item) for item in body.get("themes", [])]
                    if isinstance(body.get("themes"), list)
                    else None,
                    episode_keys=list(body.get("episode_keys") or []),
                    rating=body.get("rating"),
                    raw_directives=str(body.get("raw_directives") or ""),
                    with_identity=body.get("theme") == "episode_rating",
                )
                self.send_json({"ok": True, **(result if isinstance(result, dict) else {"event_id": result})}, 201)
            elif path.endswith("/rating") and path.startswith("/api/animes/"):
                anime_id = int(path.split("/")[3])
                rating = str(body.get("rating") or "").strip()
                if not rating:
                    deleted = self.database.clear_anime_rating(anime_id)
                    self.send_json({"ok": True, "deleted": deleted})
                else:
                    event_id = self.database.add_anime_rating(anime_id, rating)
                    self.send_json({"ok": True, "event_id": event_id}, 201)
            elif path == "/api/rankings":
                template_id = body.get("template_id")
                board = self.database.create_ranking_board(str(body.get("name") or ""), int(template_id) if template_id not in (None, "") else None)
                self.send_json({"ok": True, "board": board, "boards": self.database.list_ranking_boards()}, 201)
            elif path == "/api/ranking-templates":
                template = self.database.create_ranking_template(str(body.get("name") or ""), list(body.get("tiers") or []))
                self.send_json({"ok": True, "template": template, "templates": self.database.list_ranking_templates()}, 201)
            elif path.startswith("/api/rankings/"):
                parts = path.split("/")
                board_id = int(parts[3])
                if path.endswith("/tiers"):
                    board = self.database.add_ranking_tier(board_id, str(body.get("name") or ""))
                elif path.endswith("/import"):
                    board = self.database.import_ranking_items(board_id, list(body.get("anime_ids") or []))
                elif path.endswith("/move"):
                    placements = body.get("placements")
                    if not isinstance(placements, dict):
                        raise ValueError("排名位置格式错误")
                    board = self.database.save_ranking_placements(board_id, placements)
                else:
                    self.send_error_json(404, "接口不存在")
                    return
                self.send_json({"ok": True, "board": board, "boards": self.database.list_ranking_boards()})
            elif path == "/api/animes/custom-sort":
                anime_ids = body.get("anime_ids")
                if not isinstance(anime_ids, list):
                    raise ValueError("自定义排序格式错误")
                self.send_json(
                    {
                        "ok": True,
                        "animes": self.database.set_custom_sort_order(anime_ids),
                    }
                )
            elif path.endswith("/age-related") and path.startswith("/api/animes/"):
                anime_id = int(path.split("/")[3])
                self.send_json({"ok": True, "related": self.age.fetch_related(anime_id)})
            elif path.endswith("/characters") and path.startswith("/api/animes/"):
                if not self.database.get_settings().get("show_character_tab", True):
                    raise ValueError("请先在设置中开启人物分栏")
                anime_id = int(path.split("/")[3])
                self.send_json({"ok": True, "characters": self.sync.enrich_characters(anime_id)})
            elif path.endswith("/comments") and path.startswith("/api/animes/"):
                anime_id = int(path.split("/")[3])
                event_id = self.database.add_anime_comment(
                    anime_id,
                    str(body.get("content") or ""),
                    raw_directives=str(body.get("raw_directives") or ""),
                )
                self.send_json({"ok": True, "event_id": event_id}, 201)
            elif path.endswith("/episode-titles") and path.startswith("/api/animes/"):
                if not self.database.get_settings().get("show_episode_titles_on_hover"):
                    raise ValueError("请先在设置中开启单集名称悬浮提示")
                anime_id = int(path.split("/")[3])
                self.send_json(
                    {"ok": True, "anime": self.sync.enrich_episode_titles(anime_id)}
                )
            elif path.endswith("/progress") and path.startswith("/api/animes/"):
                anime_id = int(path.split("/")[3])
                episode_payload = body.get("episode_keys")
                if episode_payload is None:
                    episode_payload = body.get("episodes") or []
                result = self.database.set_progress(
                    anime_id, list(episode_payload or [])
                )
                self.send_json({"ok": True, **result})
            elif path.endswith("/episode-count") and path.startswith(
                "/api/animes/"
            ):
                anime_id = int(path.split("/")[3])
                anime = self.database.set_episode_count(
                    anime_id, int(body.get("episode_count") or 0)
                )
                self.send_json({"ok": True, "anime": anime})
            else:
                self.send_error_json(404, "接口不存在")
        except json.JSONDecodeError:
            self.send_error_json(400, "JSON 格式错误")
        except PermissionError as error:
            self.send_error_json(403, str(error))
        except OfflineError as error:
            self.send_error_json(502, str(error))
        except (ValueError, KeyError) as error:
            self.send_error_json(getattr(error, "status", 400), str(error), getattr(error, "code", ""))
        except Exception as error:
            self.unexpected_error(error)
