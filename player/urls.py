from django.urls import path, re_path

from . import api, spa, views

# JSON API; see docs/react-port.md for the contract.
api_patterns = [
    path('api/session/', api.session, name='api_session'),
    path('api/auth/login/', api.auth_login_view, name='api_login'),
    path('api/auth/logout/', api.auth_logout_view, name='api_logout'),
    path('api/auth/register/', api.auth_register, name='api_register'),
    path('api/profile/', api.profile, name='api_profile'),

    path('api/tracks/', api.tracks, name='api_tracks'),
    path('api/tracks/options/', api.track_options, name='api_track_options'),
    path('api/tracks/access/', api.track_access, name='api_track_access'),
    path('api/tracks/<int:track_id>/', api.track_detail, name='api_track_detail'),
    path('api/tracks/<int:track_id>/transcript/', api.track_transcript, name='api_track_transcript'),
    path('api/tracks/<int:track_id>/transcript/cancel/', api.cancel_transcript, name='api_cancel_transcript'),
    path('api/tracks/<int:track_id>/transcript/segments/', api.transcript_segments, name='api_transcript_segments'),
    path('api/profile/avatar/', api.avatar, name='api_avatar'),
    path('api/profile/background/', api.background, name='api_background'),
    path('api/profile/appearance/', api.appearance, name='api_appearance'),
    path('api/profile/privacy/', api.privacy, name='api_privacy'),
    path('api/profile/home/', api.home_sections, name='api_home_sections'),
    path('api/library/', api.library, name='api_library'),
    path('api/home/', api.home, name='api_home'),
    path('api/transcripts/', api.transcripts, name='api_transcripts'),
    path('api/transcripts/search/', api.search_transcripts, name='api_search_transcripts'),

    path('api/playlists/', api.playlists, name='api_playlists'),
    path('api/playlists/upload/', api.upload_playlist, name='api_upload_playlist'),
    path('api/playlists/<int:playlist_id>/', api.playlist_detail_view, name='api_playlist_detail'),
    path('api/playlists/<int:playlist_id>/reorder/', api.reorder_playlist, name='api_reorder_playlist'),
    path('api/playlists/<int:playlist_id>/tracks/', api.toggle_playlist_track, name='api_toggle_playlist_track'),
    path('api/playlists/<int:playlist_id>/tracks/<int:track_id>/', api.remove_playlist_track,
         name='api_remove_playlist_track'),

    path('api/playlists/<int:playlist_id>/shares/', api.playlist_shares, name='api_playlist_shares'),
    path('api/playlists/<int:playlist_id>/shares/<int:user_id>/', api.playlist_share, name='api_playlist_share'),
    path('api/playlists/<int:playlist_id>/friends/', api.playlist_friends, name='api_playlist_friends'),

    path('api/friends/', api.friends, name='api_friends'),
    path('api/friends/requests/', api.friend_requests, name='api_friend_requests'),
    path('api/friends/requests/<int:request_id>/', api.friend_request, name='api_friend_request'),
    path('api/friends/<int:user_id>/', api.friend, name='api_friend'),

    path('api/shared-sessions/', api.shared_session_list, name='api_shared_sessions'),
    path('api/shared-sessions/<int:session_id>/', api.shared_session, name='api_shared_session'),
    path('api/shared-sessions/<int:session_id>/queue/', api.shared_session_queue, name='api_shared_session_queue'),
    path('api/shared-sessions/<int:session_id>/commands/', api.shared_session_commands, name='api_shared_session_commands'),
    path('api/shared-sessions/<int:session_id>/join/', api.shared_session_join, name='api_shared_session_join'),
    path('api/shared-sessions/<int:session_id>/members/<int:user_id>/', api.shared_session_member,
         name='api_shared_session_member'),

    path('api/playlists/<int:playlist_id>/ebook/', api.playlist_ebook, name='api_playlist_ebook'),
    path('api/playlists/<int:playlist_id>/ebook/transcribe/', api.transcribe_for_ebook, name='api_ebook_transcribe'),
    path('api/playlists/<int:playlist_id>/ebook/sync/', api.ebook_sync, name='api_ebook_sync'),
    path('api/tracks/<int:track_id>/ebook/sync/', api.track_ebook_sync, name='api_track_ebook_sync'),
    path('api/ebooks/<int:ebook_id>/content/', api.ebook_content, name='api_ebook_content'),
    path('api/ebooks/<int:ebook_id>/files/<int:number>/', api.ebook_file, name='api_ebook_file'),
    path('api/ebooks/<int:ebook_id>/annotations/', api.ebook_notes, name='api_ebook_notes'),
    path('api/ebooks/<int:ebook_id>/annotations/<uuid:annotation_id>/', api.ebook_annotation, name='api_ebook_annotation'),
    path('api/ebooks/<int:ebook_id>/reading/', api.ebook_reading, name='api_ebook_reading'),

    path('api/playback/', api.playback, name='api_playback'),
    path('api/devices/commands/', api.device_commands, name='api_device_commands'),
    path('api/devices/<str:device_id>/commands/', api.device_command, name='api_device_command'),
    path('api/devices/<str:device_id>/leave/', api.device_leave, name='api_device_leave'),
    path('api/update_playback_state/', api.legacy_update_playback_state, name='update_playback_state'),

    path('api/bookmarks/', api.bookmarks, name='api_bookmarks'),
    path('api/bookmarks/grouped/', api.grouped_bookmarks, name='api_grouped_bookmarks'),
    path('api/bookmarks/<int:bookmark_id>/', api.bookmark_detail, name='api_bookmark_detail'),
    path('api/bookmarks/<int:bookmark_id>/play/', api.play_bookmark, name='api_play_bookmark'),

    # Any other /api/.../ path: JSON 404 (paths without the trailing slash
    # still get CommonMiddleware's APPEND_SLASH redirect).
    re_path(r'^api/(?:.*/)?$', api.not_found),
]

urlpatterns = api_patterns + [
    path('track/<int:track_id>/stream/', views.stream_track, name='stream_track'),
    path('track/<int:track_id>/download/', views.download_track, name='download_track'),
    path('track/<int:track_id>/transcript/export/', views.export_transcript, name='export_transcript'),
    path('ebook/<int:ebook_id>/download/', views.download_ebook, name='download_ebook'),
    path('sw.js', spa.service_worker, name='service_worker'),
    path('manifest.webmanifest', spa.web_manifest, name='web_manifest'),
]
