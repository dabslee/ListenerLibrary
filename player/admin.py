from django.contrib import admin
from .models import (
    UserProfile, Track, UserPlaybackState, PodcastProgress, Bookmark,
    Transcript, UserTrackLastPlayed, Playlist, PlaylistItem, Ebook,
    EbookAnnotation, EbookReading, Friendship, SharedSession, SharedSessionMember,
)


class PlaylistItemInline(admin.TabularInline):
    model = PlaylistItem
    extra = 1
    raw_id_fields = ('track',)
    ordering = ('order',)


@admin.register(Playlist)
class PlaylistAdmin(admin.ModelAdmin):
    list_display = ('name', 'owner', 'accessor_count', 'track_count')
    search_fields = ('name', 'owner__username')
    list_filter = ('owner',)
    autocomplete_fields = ('owner',)
    filter_horizontal = ('accessors',)
    inlines = [PlaylistItemInline]

    def accessor_count(self, obj):
        return obj.accessors.count()
    accessor_count.short_description = 'Accessors'

    def track_count(self, obj):
        return obj.tracks.count()
    track_count.short_description = 'Tracks'


@admin.register(Ebook)
class EbookAdmin(admin.ModelAdmin):
    list_display = ('title', 'author', 'playlist', 'created_at')
    list_select_related = ('playlist',)

    # Another file needs to be read again, which only uploading it does.
    def has_change_permission(self, request, obj=None):
        return False

    def has_add_permission(self, request):
        return False


@admin.register(EbookAnnotation)
class EbookAnnotationAdmin(admin.ModelAdmin):
    list_display = ('user', 'ebook', 'kind', 'start_sentence')
    list_select_related = ('user', 'ebook__playlist')
    raw_id_fields = ('user', 'ebook')


@admin.register(EbookReading)
class EbookReadingAdmin(admin.ModelAdmin):
    list_display = ('user', 'ebook', 'sentence')
    list_select_related = ('user', 'ebook__playlist')
    raw_id_fields = ('user', 'ebook')


@admin.register(Friendship)
class FriendshipAdmin(admin.ModelAdmin):
    list_display = ('from_user', 'to_user', 'created_at', 'accepted_at')
    list_select_related = ('from_user', 'to_user')
    search_fields = ('from_user__username', 'to_user__username')
    raw_id_fields = ('from_user', 'to_user')


class SharedSessionMemberInline(admin.TabularInline):
    model = SharedSessionMember
    extra = 0
    raw_id_fields = ('user',)


@admin.register(SharedSession)
class SharedSessionAdmin(admin.ModelAdmin):
    list_display = ('host', 'started_at', 'expires_at', 'track')
    list_select_related = ('host', 'track')
    raw_id_fields = ('host', 'track', 'next_track', 'playlist')
    inlines = [SharedSessionMemberInline]


admin.site.register(Track)
admin.site.register(UserPlaybackState)
admin.site.register(PodcastProgress)
admin.site.register(Bookmark)
admin.site.register(UserProfile)
admin.site.register(Transcript)
admin.site.register(UserTrackLastPlayed)
