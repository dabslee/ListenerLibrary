import os
import re
import mimetypes
import logging
import tempfile
from contextlib import ExitStack
from urllib.parse import quote
from datetime import datetime, timezone as dt_timezone
from django.core.paginator import Paginator
from django.core.files.base import ContentFile, File
from django.shortcuts import render, redirect, get_object_or_404
from django.template.loader import render_to_string
from django.contrib.auth.decorators import login_required
from django.contrib.auth.forms import UserCreationForm
from django.contrib.auth import login, authenticate
from django.http import FileResponse, StreamingHttpResponse, JsonResponse
from django.views.decorators.http import require_POST
from django.views.decorators.csrf import csrf_exempt
from . import m4b
from .forms import TrackForm, TrackUploadForm, PlaylistForm, BookmarkForm, PlaylistUploadForm, TranscriptUploadForm
from .models import Track, UserPlaybackState, PodcastProgress, Playlist, PlaylistItem, UserTrackLastPlayed, Bookmark, Transcript
from mutagen import File as MutagenFile
import pysrt
from django.utils import timezone
from django.db import models, transaction
from wsgiref.util import FileWrapper
from django.http import HttpResponse
from django.urls import reverse
import json
from django.conf import settings

@login_required
def track_list(request):
    # Initial query
    tracks_query = Track.objects.filter(owner=request.user).select_related('transcript').prefetch_related('playlists')

    # Filtering
    title_search_query = request.GET.get('search_title') or request.GET.get('search')
    selected_artist = request.GET.get('artist')
    selected_playlist_id = request.GET.get('playlist')
    sort_option = request.GET.get('sort', 'name')

    if title_search_query:
        tracks_query = tracks_query.filter(
            models.Q(name__icontains=title_search_query) |
            models.Q(artist__icontains=title_search_query)
        )
    if selected_artist:
        tracks_query = tracks_query.filter(artist=selected_artist)
    if selected_playlist_id:
        tracks_query = tracks_query.filter(playlists__id=selected_playlist_id)

    # Sorting
    if sort_option == 'last_played':
        tracks_query = tracks_query.annotate(
            user_last_played=models.Max('usertracklastplayed__last_played', filter=models.Q(usertracklastplayed__user=request.user))
        ).order_by(models.F('user_last_played').desc(nulls_last=True))
    elif sort_option == 'last_modified':
        tracks_query = tracks_query.order_by('-updated_at', '-id')
    else: # 'name'
        tracks_query = tracks_query.order_by('name')

    playlists = Playlist.objects.filter(owner=request.user)
    artists = Track.objects.filter(owner=request.user).values_list('artist', flat=True).distinct().order_by('artist')

    # Pagination
    paginator = Paginator(tracks_query, 10)  # Show 10 tracks per page
    page_number = request.GET.get('page')
    page_obj = paginator.get_page(page_number)

    # Prepare track data with progress and last played info
    track_ids = [t.id for t in page_obj.object_list]
    podcast_progress = PodcastProgress.objects.filter(user=request.user, track_id__in=track_ids)
    podcast_progress_map = {p.track_id: p.position for p in podcast_progress}
    last_played_data = UserTrackLastPlayed.objects.filter(user=request.user, track_id__in=track_ids)
    last_played_map = {lp.track_id: lp.last_played for lp in last_played_data}

    for track in page_obj.object_list:
        last_played_dt = last_played_map.get(track.id)
        track.last_played_iso = last_played_dt.isoformat() if last_played_dt else ''
        if track.type == 'podcast':
            position = podcast_progress_map.get(track.id, 0)
            track.position = position
            track.progress_percentage = (position / track.duration) * 100 if track.duration and track.duration > 0 else 0
        else:
            track.position = 0
            track.progress_percentage = 0

    if request.headers.get('x-requested-with') == 'XMLHttpRequest':
        track_html = render_to_string(
            'player/partials/track_list_items.html',
            {'tracks': page_obj.object_list, 'playlists': playlists}
        )
        pagination_html = render_to_string(
            'player/partials/pagination.html',
            {'page': page_obj}
        )
        return JsonResponse({'track_html': track_html, 'pagination_html': pagination_html})

    # Calculate storage usage for initial load
    current_storage_usage = tracks_query.aggregate(total_size=models.Sum('file_size'))['total_size'] or 0
    user_storage_limit_bytes = request.user.userprofile.storage_limit_gb * 1024 * 1024 * 1024
    storage_percentage = (current_storage_usage / user_storage_limit_bytes) * 100 if user_storage_limit_bytes > 0 else 0

    bookmarks = Bookmark.objects.filter(user=request.user).order_by('name')
    bookmark_form = BookmarkForm()

    context = {
        'tracks': page_obj,
        'playlists': playlists,
        'artists': artists,
        'selected_playlist_id': int(request.GET.get('playlist')) if request.GET.get('playlist') else None,
        'selected_artist': request.GET.get('artist'),
        'search_title_query': title_search_query,
        'sort_option': request.GET.get('sort', 'name'),
        'storage_usage': current_storage_usage,
        'storage_limit': user_storage_limit_bytes,
        'storage_percentage': storage_percentage,
        'bookmarks': bookmarks,
        'bookmark_form': bookmark_form,
    }
    return render(request, 'player/track_list.html', context)

@login_required
def play_focus(request):
    return render(request, 'player/play_focus.html')


@login_required
def downloads(request):
    """Offline library page. The track list is populated client-side from
    IndexedDB so it works even with no network connection."""
    return render(request, 'player/downloads.html')


def service_worker(request):
    """Serve the service worker from the site root so its scope covers the
    whole origin."""
    response = render(request, 'player/sw.js', content_type='application/javascript')
    response['Service-Worker-Allowed'] = '/'
    response['Cache-Control'] = 'no-cache'
    return response


def web_manifest(request):
    """Serve the PWA web app manifest."""
    return render(request, 'player/manifest.json', content_type='application/manifest+json')

@login_required
def profile(request):
    return render(request, 'registration/profile.html')

from .models import UserProfile
from django.db.models import Sum

def register(request):
    if request.method == 'POST':
        form = UserCreationForm(request.POST)
        total_storage_limit = UserProfile.objects.aggregate(Sum('storage_limit_gb'))['storage_limit_gb__sum'] or 0
        if total_storage_limit + settings.DEFAULT_USER_STORAGE_LIMIT_GB > settings.STORAGE_LIMIT_GB_TOTAL:
            form.add_error(None, "Registration is currently disabled due to storage limitations.")
            return render(request, 'registration/register.html', {'form': form})

        if form.is_valid():
            user = form.save()
            # UserProfile is created automatically by the post_save signal
            login(request, user, backend='django.contrib.auth.backends.ModelBackend')
            return redirect('track_list')
    else:
        form = UserCreationForm()
    return render(request, 'registration/register.html', {'form': form})

@login_required
def upload_track(request):
    is_ajax = request.headers.get('X-Requested-With') == 'XMLHttpRequest'

    request_transcript_checked = False
    transcript_form = TranscriptUploadForm()
    transcript_form.fields['source_file'].required = False

    # Arriving from a playlist's "Upload Track" button preselects that playlist
    # and returns there afterwards. The form posts back to the same URL, so the
    # query parameter is present on POST too.
    from_playlist_id = request.GET.get('playlist')

    if request.method == 'POST':
        form = TrackUploadForm(request.POST, request.FILES, user=request.user)
        transcript_form = TranscriptUploadForm(request.POST, request.FILES)
        transcript_form.fields['source_file'].required = False
        request_transcript = request.POST.get('request_transcript') == 'on'
        request_transcript_checked = request_transcript
        transcript_file = request.FILES.get('source_file')
        transcript_error = None
        transcript_content = None

        if transcript_file:
            if not transcript_file.name.lower().endswith('.srt'):
                transcript_error = "Only .srt files are supported for upload."
            else:
                try:
                    transcript_content = transcript_file.read().decode('utf-8')
                    pysrt.from_string(transcript_content)
                except Exception as e:
                    transcript_error = f"Invalid SRT file: {e}"
                finally:
                    transcript_file.seek(0)

        if form.is_valid() and not transcript_error:
            track = form.save(commit=False)
            track.owner = request.user

            audio_file = request.FILES['file']
            new_track_size = audio_file.size
            current_storage_usage = Track.objects.filter(owner=request.user).aggregate(total_size=models.Sum('file_size'))['total_size'] or 0
            user_storage_limit_bytes = request.user.userprofile.storage_limit_gb * 1024 * 1024 * 1024

            if current_storage_usage + new_track_size > user_storage_limit_bytes:
                form.add_error(None, f"Uploading this track would exceed your {request.user.userprofile.storage_limit_gb}GB storage limit.")
                if is_ajax:
                    return JsonResponse({'status': 'error', 'errors': form.errors.get_json_data()}, status=400)
                return render(request, 'player/upload_track.html', {'form': form})

            track.file_size = new_track_size

            try:
                audio = MutagenFile(audio_file)
                if audio:
                    track.duration = audio.info.length
            except Exception as e:
                logging.error(f"Error reading audio file metadata: {e}")
            finally:
                audio_file.seek(0)

            track.save()

            target_playlists = list(form.cleaned_data.get('playlists') or [])
            for playlist in target_playlists:
                max_order = playlist.playlistitem_set.aggregate(models.Max('order'))['order__max']
                PlaylistItem.objects.create(
                    playlist=playlist,
                    track=track,
                    order=(max_order + 1) if max_order is not None else 0,
                )
                playlist.touch()

            if transcript_file and not transcript_error:
                transcript = Transcript(
                    track=track,
                    source_file=transcript_file,
                    content=transcript_content or ''
                )
                transcript.status = 'completed'
                transcript.error_message = None
                transcript.save()
            elif request_transcript:
                Transcript.objects.update_or_create(
                    track=track,
                    defaults={
                        'status': 'pending',
                        'source_file': None,
                        'error_message': None,
                        'content': ''
                    }
                )

            redirect_url = reverse('track_list')
            if from_playlist_id and any(str(p.id) == from_playlist_id for p in target_playlists):
                redirect_url = reverse('playlist_detail', args=[from_playlist_id])

            if is_ajax:
                return JsonResponse({
                    'status': 'success',
                    'message': 'Track uploaded successfully!',
                    'redirect_url': redirect_url
                })
            return redirect(redirect_url)
        else:
            if transcript_error:
                transcript_form.add_error('source_file', transcript_error)
            if is_ajax:
                errors = form.errors.get_json_data()
                transcript_errors = transcript_form.errors.get_json_data()
                errors.update(transcript_errors)
                return JsonResponse({'status': 'error', 'errors': errors}, status=400)
    else:
        initial = {}
        if from_playlist_id and from_playlist_id.isdigit():
            initial['playlists'] = Playlist.objects.filter(pk=from_playlist_id, owner=request.user)
        form = TrackUploadForm(user=request.user, initial=initial)

    return render(request, 'player/upload_track.html', {
        'form': form,
        'transcript_form': transcript_form,
        'request_transcript_checked': request_transcript_checked
    })

@login_required
@require_POST
def delete_track_api(request, track_id):
    track = get_object_or_404(Track, pk=track_id, owner=request.user)
    try:
        track.delete()
        return JsonResponse({'status': 'success', 'message': f'Track "{track.name}" deleted successfully.'})
    except Exception as e:
        return JsonResponse({'status': 'error', 'message': str(e)}, status=500)

@login_required
def edit_track(request, track_id):
    track = get_object_or_404(Track, pk=track_id, owner=request.user)

    if request.method == 'POST':
        form = TrackForm(request.POST, request.FILES, instance=track)
        if form.is_valid():
            edited_track = form.save(commit=False)

            if 'file' in request.FILES:
                audio_file = request.FILES['file']
                new_track_size = audio_file.size
                old_track_size = track.file_size or 0

                # Check storage limit
                current_storage_usage = Track.objects.filter(owner=request.user).exclude(pk=track_id).aggregate(total_size=models.Sum('file_size'))['total_size'] or 0
                user_storage_limit_bytes = request.user.userprofile.storage_limit_gb * 1024 * 1024 * 1024
                if current_storage_usage + new_track_size > user_storage_limit_bytes:
                    form.add_error(None, f"Uploading this track would exceed your {request.user.userprofile.storage_limit_gb}GB storage limit.")
                    return render(request, 'player/edit_track.html', {'form': form, 'track': track})

                edited_track.file_size = new_track_size

                # Calculate duration
                try:
                    audio = MutagenFile(audio_file)
                    if audio:
                        edited_track.duration = audio.info.length
                except Exception as e:
                    print(f"Error reading audio file metadata: {e}")
                finally:
                    audio_file.seek(0)

            edited_track.save()
            form.save_m2m()
            return redirect('track_list')
    else:
        form = TrackForm(instance=track)

    transcript_form = TranscriptUploadForm()
    try:
        transcript = track.transcript
    except Transcript.DoesNotExist:
        transcript = None

    return render(request, 'player/edit_track.html', {
        'form': form,
        'track': track,
        'transcript_form': transcript_form,
        'transcript': transcript
    })


@login_required
@require_POST
def update_transcript(request, track_id):
    track = get_object_or_404(Track, pk=track_id, owner=request.user)
    action = request.POST.get('action')

    if action == 'request':
        Transcript.objects.update_or_create(
            track=track,
            defaults={'status': 'pending', 'source_file': None, 'error_message': None}
        )
    elif action == 'upload':
        form = TranscriptUploadForm(request.POST, request.FILES)
        if form.is_valid():
            transcript, created = Transcript.objects.get_or_create(track=track)
            f = request.FILES['source_file']
            transcript.source_file = f

            if f.name.lower().endswith('.srt'):
                try:
                    # Validate SRT
                    content = f.read().decode('utf-8')
                    pysrt.from_string(content) # Check if valid
                    transcript.content = content
                    transcript.status = 'completed'
                    transcript.error_message = None
                except Exception as e:
                    transcript.status = 'failed'
                    transcript.error_message = f"Invalid SRT file: {e}"
            else:
                # We removed support for non-srt files for alignment
                # Just ignore or set error? Setting error for now to be safe.
                transcript.status = 'failed'
                transcript.error_message = "Only .srt files are supported for upload."

            transcript.save()
        else:
             # Handle invalid form if necessary, though simpler to redirect with error in session if needed
             pass

    return redirect('edit_track', track_id=track_id)

@login_required
def transcript_list(request):
    transcripts = Transcript.objects.filter(track__owner=request.user).select_related('track').order_by('-created_at')

    paginator = Paginator(transcripts, 20)
    page_number = request.GET.get('page')
    page_obj = paginator.get_page(page_number)

    return render(request, 'player/transcript_list.html', {'transcripts': page_obj})

@login_required
def get_transcript_status(request, track_id):
    track = get_object_or_404(Track, pk=track_id)
    if track.owner != request.user:
        return JsonResponse({'status': 'error', 'message': 'Permission denied'}, status=403)

    try:
        transcript = track.transcript
        status_html = render_to_string('player/partials/transcript_status.html', {'transcript': transcript})
        actions_html = render_to_string('player/partials/transcript_actions.html', {
            'transcript': transcript,
            'track': track,
            'show_edit_track': request.GET.get('show_edit_track') == 'true'
        }, request=request)
        return JsonResponse({
            'status': transcript.status,
            'html': status_html,
            'actions_html': actions_html
        })
    except Transcript.DoesNotExist:
        return JsonResponse({'status': 'none', 'html': ''})

@login_required
def get_transcript_json(request, track_id):
    track = get_object_or_404(Track, pk=track_id) # Allow reading public tracks if shared? Assuming owner for now or public.
    # If tracks are private to owner:
    if track.owner != request.user:
        return JsonResponse({'status': 'error', 'message': 'Permission denied'}, status=403)

    try:
        transcript = track.transcript
        if transcript.status != 'completed':
            return JsonResponse({'status': 'unavailable'})

        subs = pysrt.from_string(transcript.content)
        data = []
        for sub in subs:
            data.append({
                'start': sub.start.ordinal / 1000.0,
                'end': sub.end.ordinal / 1000.0,
                'text': sub.text
            })
        return JsonResponse({'status': 'success', 'transcript': data})
    except Transcript.DoesNotExist:
        return JsonResponse({'status': 'unavailable'})


@login_required
def export_transcript(request, track_id):
    track = get_object_or_404(Track, pk=track_id, owner=request.user)
    try:
        transcript = track.transcript
    except Transcript.DoesNotExist:
        return HttpResponse("Transcript not found.", status=404)

    if transcript.status != 'completed' or not transcript.content:
        return HttpResponse("Transcript not available for export.", status=400)

    response = HttpResponse(transcript.content, content_type='application/x-subrip')
    response['Content-Disposition'] = f'attachment; filename="{track.name}.srt"'
    return response


@login_required
@require_POST
def cancel_transcript(request, track_id):
    track = get_object_or_404(Track, pk=track_id, owner=request.user)
    try:
        transcript = track.transcript
    except Transcript.DoesNotExist:
        return JsonResponse({'status': 'error', 'message': 'Transcript not found.'}, status=404)

    if transcript.status not in ['pending', 'processing']:
        return JsonResponse({'status': 'error', 'message': 'Only pending or processing transcripts can be cancelled.'}, status=400)

    transcript.status = 'failed'
    transcript.error_message = 'Cancelled by user.'
    transcript.save()

    status_html = render_to_string('player/partials/transcript_status.html', {'transcript': transcript})
    actions_html = render_to_string('player/partials/transcript_actions.html', {
        'transcript': transcript,
        'track': track,
        'show_edit_track': request.GET.get('show_edit_track') == 'true' or request.headers.get('Referer', '').endswith('/edit/')
    }, request=request)
    return JsonResponse({
        'status': 'success',
        'html': status_html,
        'actions_html': actions_html
    })

@login_required
def download_track(request, track_id):
    track = get_object_or_404(Track, pk=track_id, owner=request.user)
    return FileResponse(track.file, as_attachment=True, filename=track.file.name)


@login_required
def playlist_list(request):
    playlists = Playlist.objects.filter(
        models.Q(owner=request.user) | models.Q(accessors=request.user)
    ).distinct()
    form = PlaylistUploadForm()
    return render(request, 'player/playlist_list.html', {
        'playlists': playlists,
        'upload_form': form,
        'current_user_id': request.user.id,
    })

@login_required
def create_playlist(request):
    if request.method == 'POST':
        form = PlaylistForm(request.POST, request.FILES, user=request.user)
        if form.is_valid():
            playlist = form.save(commit=False)
            playlist.owner = request.user
            playlist.save()
            form.save_m2m()
            return redirect('playlist_list')
    else:
        form = PlaylistForm(user=request.user)
    return render(request, 'player/create_playlist.html', {'form': form})

def _accessible_playlists(user):
    """Playlists a user may view/play: ones they own or are an accessor of."""
    return Playlist.objects.filter(
        models.Q(owner=user) | models.Q(accessors=user)
    ).distinct()


@login_required
def playlist_detail(request, playlist_id):
    playlist = get_object_or_404(_accessible_playlists(request.user), pk=playlist_id)
    is_owner = playlist.owner_id == request.user.id
    # Use select_related to fetch track details efficiently to prevent N+1 queries
    playlist_items = playlist.playlistitem_set.select_related('track', 'track__transcript').all()

    # Total length of the whole playlist (independent of any active filter)
    total_duration = playlist.playlistitem_set.aggregate(
        total=models.Sum('track__duration')
    )['total'] or 0

    # Filtering
    title_search_query = request.GET.get('search_title') or request.GET.get('search')

    if title_search_query:
        playlist_items = playlist_items.filter(
            models.Q(track__name__icontains=title_search_query) |
            models.Q(track__artist__icontains=title_search_query)
        )

    # Get track IDs to fetch their progress in one go
    track_ids = [item.track.id for item in playlist_items]

    # Fetch podcast progress for all relevant tracks
    podcast_progress = PodcastProgress.objects.filter(user=request.user, track_id__in=track_ids)
    podcast_progress_map = {p.track_id: p.position for p in podcast_progress}

    # Attach progress data to each track object
    tracks_json_data = []
    for item in playlist_items:
        track = item.track
        if track.type == 'podcast':
            position = podcast_progress_map.get(track.id, 0)
            track.position = position
            if track.duration and track.duration > 0:
                track.progress_percentage = (position / track.duration) * 100
            else:
                track.progress_percentage = 0
        else:
            # Ensure non-podcast tracks have default values
            track.position = 0
            track.progress_percentage = 0

        tracks_json_data.append({
            'id': track.id,
            'name': track.name,
            'artist': track.artist,
            'stream_url': request.build_absolute_uri(reverse('stream_track', args=[track.id])),
            'icon_url': request.build_absolute_uri(track.icon.url) if track.icon else None,
            'type': track.type,
            'position': track.position,
            'duration': track.duration or 0
        })

    if request.headers.get('x-requested-with') == 'XMLHttpRequest':
        html = render_to_string(
            'player/partials/playlist_item_list.html',
            {'playlist': playlist, 'playlist_items': playlist_items, 'is_owner': is_owner},
            request=request
        )
        return JsonResponse({
            'html': html,
            'playlist_data': tracks_json_data
        })

    context = {
        'playlist': playlist,
        'playlist_items': playlist_items,
        'search_title_query': title_search_query,
        'is_owner': is_owner,
        'total_duration': total_duration,
    }
    return render(request, 'player/playlist_detail.html', context)

@login_required
def edit_playlist(request, playlist_id):
    playlist = get_object_or_404(Playlist, pk=playlist_id, owner=request.user)
    if request.method == 'POST':
        form = PlaylistForm(request.POST, request.FILES, instance=playlist, user=request.user)
        if form.is_valid():
            playlist = form.save(commit=False)
            playlist.owner = request.user
            playlist.save()

            form.save_m2m()

            return redirect('playlist_list')
    else:
        form = PlaylistForm(instance=playlist, user=request.user)
    return render(request, 'player/edit_playlist.html', {'form': form, 'playlist': playlist})

def _expand_playlist_uploads(uploaded_files, work_dir, open_files):
    """Turn the files uploaded for a playlist into a list of tracks to create.

    Ordinary audio files become one track each. An .m4b audiobook is split
    into one track per chapter (see player.m4b). Each entry is a dict of
    name, artist, file (a django File), duration and size.
    """
    entries = []
    for upload_index, audio_file in enumerate(uploaded_files):
        stem = os.path.splitext(os.path.basename(audio_file.name))[0]

        if not m4b.is_m4b(audio_file.name):
            try:
                audio = MutagenFile(audio_file)
                duration = audio.info.length if audio else 0
            except Exception:
                duration = 0
            finally:
                audio_file.seek(0)
            entries.append({'name': stem, 'artist': None, 'file': audio_file,
                            'duration': duration, 'size': audio_file.size})
            continue

        # ffmpeg needs a path. Large uploads are already on disk; small ones
        # are held in memory and get written out first.
        if hasattr(audio_file, 'temporary_file_path'):
            source_path = audio_file.temporary_file_path()
        else:
            source_path = os.path.join(work_dir, f'source-{upload_index}.m4b')
            with open(source_path, 'wb') as out:
                for chunk in audio_file.chunks():
                    out.write(chunk)

        try:
            info = m4b.probe(source_path)
            chapter_dir = os.path.join(work_dir, f'chapters-{upload_index}')
            os.makedirs(chapter_dir)
            pieces = m4b.split(source_path, info['chapters'], chapter_dir)
        except m4b.M4BError as e:
            raise m4b.M4BError(f'{audio_file.name}: {e}') from e

        for number, (chapter, piece) in enumerate(zip(info['chapters'], pieces), start=1):
            handle = open_files.enter_context(open(piece, 'rb'))
            entries.append({
                # A file without chapters keeps its own name.
                'name': (chapter['title'] or stem)[:255],
                'artist': info['artist'][:255] if info['artist'] else None,
                'file': File(handle, name=f'{stem} - {number:03d}.m4a'),
                'duration': chapter['end'] - chapter['start'],
                'size': os.path.getsize(piece),
            })
    return entries


@login_required
def upload_playlist(request):
    is_ajax = request.headers.get('X-Requested-With') == 'XMLHttpRequest'

    if request.method == 'POST':
        form = PlaylistUploadForm(request.POST, request.FILES)
        if form.is_valid():
            uploaded_tracks = request.FILES.getlist('tracks')
            if not uploaded_tracks:
                form.add_error(None, "Please select at least one track file.")
                if is_ajax:
                    return JsonResponse({'status': 'error', 'errors': form.errors.get_json_data()}, status=400)
                return render(request, 'player/upload_playlist.html', {'form': form})

            current_storage_usage = Track.objects.filter(owner=request.user).aggregate(total_size=models.Sum('file_size'))['total_size'] or 0
            total_new_size = sum(audio_file.size for audio_file in uploaded_tracks)
            user_storage_limit_bytes = request.user.userprofile.storage_limit_gb * 1024 * 1024 * 1024
            if current_storage_usage + total_new_size > user_storage_limit_bytes:
                form.add_error(None, f"Uploading these tracks would exceed your {request.user.userprofile.storage_limit_gb}GB storage limit.")
                if is_ajax:
                    return JsonResponse({'status': 'error', 'errors': form.errors.get_json_data()}, status=400)
                return render(request, 'player/upload_playlist.html', {'form': form})

            def fail(message, status):
                form.add_error(None, message)
                if is_ajax:
                    return JsonResponse({'status': 'error', 'errors': form.errors.get_json_data()}, status=status)
                return render(request, 'player/upload_playlist.html', {'form': form})

            # Scratch space for m4b chapter splits; the pieces are copied into
            # media storage as tracks are created, then this is removed.
            with tempfile.TemporaryDirectory() as work_dir, ExitStack() as open_files:
                try:
                    entries = _expand_playlist_uploads(uploaded_tracks, work_dir, open_files)
                except m4b.M4BError as e:
                    return fail(str(e), 400)

                try:
                    with transaction.atomic():
                        playlist = Playlist.objects.create(
                            name=form.cleaned_data['name'],
                            owner=request.user,
                            image=form.cleaned_data['image']
                        )

                        default_icon = form.cleaned_data['default_track_icon']
                        default_type = form.cleaned_data['default_track_type']
                        default_icon_bytes = None
                        default_icon_name = None
                        if default_icon:
                            default_icon_bytes = default_icon.read()
                            default_icon_name = os.path.basename(default_icon.name)
                            default_icon.seek(0)

                        for order, entry in enumerate(entries):
                            icon_file = None
                            if default_icon_bytes is not None:
                                icon_file = ContentFile(default_icon_bytes, name=default_icon_name)

                            track = Track.objects.create(
                                name=entry['name'],
                                artist=entry['artist'],
                                owner=request.user,
                                file=entry['file'],
                                icon=icon_file,
                                duration=entry['duration'],
                                file_size=entry['size'],
                                type=default_type
                            )

                            PlaylistItem.objects.create(
                                playlist=playlist,
                                track=track,
                                order=order
                            )
                except Exception:
                    logging.exception("Error uploading playlist")
                    return fail("An error occurred while uploading your playlist. Please try again.", 500)

            if is_ajax:
                return JsonResponse({'status': 'success', 'message': 'Playlist uploaded successfully!', 'redirect_url': reverse('playlist_list')})
            return redirect('playlist_list')
        else:
            if is_ajax:
                return JsonResponse({'status': 'error', 'errors': form.errors.get_json_data()}, status=400)
    else:
        form = PlaylistUploadForm()

    return render(request, 'player/upload_playlist.html', {'form': form})

@login_required
def delete_playlist(request, playlist_id):
    playlist = get_object_or_404(Playlist, pk=playlist_id, owner=request.user)
    if request.method == 'POST':
        playlist.delete()
        return redirect('playlist_list')
    return render(request, 'player/delete_playlist.html', {'playlist': playlist})

@login_required
@require_POST
def reorder_playlist(request, playlist_id):
    playlist = get_object_or_404(Playlist, pk=playlist_id, owner=request.user)
    track_ids = request.POST.getlist('track_ids[]')
    for index, track_id in enumerate(track_ids):
        PlaylistItem.objects.filter(playlist=playlist, track_id=track_id).update(order=index)
    playlist.touch()
    return JsonResponse({'status': 'success'})

@login_required
@require_POST
def add_track_to_playlist(request):
    track_id = request.POST.get('track_id')
    playlist_id = request.POST.get('playlist_id')

    track = get_object_or_404(Track, pk=track_id, owner=request.user)
    playlist = get_object_or_404(Playlist, pk=playlist_id, owner=request.user)

    playlist_item = PlaylistItem.objects.filter(playlist=playlist, track=track).first()

    if playlist_item:
        playlist_item.delete()
        action = 'removed'
        message = f'Removed {track.name} from {playlist.name}.'
    else:
        max_order = playlist.playlistitem_set.aggregate(models.Max('order'))['order__max'] or -1
        PlaylistItem.objects.create(playlist=playlist, track=track, order=max_order + 1)
        action = 'added'
        message = f'Added {track.name} to {playlist.name}.'
    playlist.touch()

    return JsonResponse({'status': 'success', 'action': action, 'message': message})

@login_required
@require_POST
def remove_track_from_playlist(request, playlist_id, track_id):
    playlist = get_object_or_404(Playlist, pk=playlist_id, owner=request.user)
    track = get_object_or_404(Track, pk=track_id, owner=request.user)

    item = get_object_or_404(PlaylistItem, playlist=playlist, track=track)
    item.delete()
    playlist.touch()

    return JsonResponse({'status': 'success', 'message': 'Track removed from playlist.'})


range_re = re.compile(r'bytes\s*=\s*(\d+)\s*-\s*(\d*)', re.I)

class RangeFileWrapper:
    def __init__(self, filelike, blksize=8192, offset=0, length=None):
        self.filelike = filelike
        self.filelike.seek(offset, os.SEEK_SET)
        self.remaining = length
        self.blksize = blksize

    def __iter__(self):
        return self

    def __next__(self):
        if self.remaining is None:
            data = self.filelike.read(self.blksize)
            if data:
                return data
            raise StopIteration()
        else:
            if self.remaining <= 0:
                raise StopIteration()
            data = self.filelike.read(min(self.remaining, self.blksize))
            if not data:
                raise StopIteration()
            self.remaining -= len(data)
            return data

    def close(self):
        # Django calls close() on streaming_content when the response ends
        # (or the client disconnects), releasing the file handle promptly.
        self.filelike.close()

@csrf_exempt
@require_POST
@login_required
def update_playback_state(request):
    try:
        data = json.loads(request.body)
        track_id = data.get('track_id')
        position = data.get('position')
        playlist_id = data.get('playlist_id')
        shuffle = data.get('shuffle', False)
        # Optional client-side capture time (epoch ms). Sent by devices syncing
        # progress recorded while offline; conflicts resolve newest-wins so a
        # stale replay never overwrites fresher state written by another device.
        recorded_at_ms = data.get('recorded_at')
        # When replaying queued per-podcast progress, only touch PodcastProgress
        # (and last-played), not the user's single "current track" state.
        podcast_only = bool(data.get('podcast_only'))

        if track_id is None or position is None:
            return JsonResponse({'status': 'error', 'message': 'Missing track_id or position'}, status=400)

        now = timezone.now()
        if recorded_at_ms is not None:
            try:
                recorded_dt = datetime.fromtimestamp(float(recorded_at_ms) / 1000.0, tz=dt_timezone.utc)
            except (TypeError, ValueError, OverflowError, OSError):
                recorded_dt = now
            # A device with a fast clock must not lock out future updates.
            if recorded_dt > now:
                recorded_dt = now
        else:
            recorded_dt = now

        track = get_object_or_404(
            Track.objects.filter(
                models.Q(owner=request.user) |
                models.Q(playlists__accessors=request.user)
            ).distinct(),
            pk=track_id,
        )
        playlist = None
        if playlist_id:
            playlist = get_object_or_404(_accessible_playlists(request.user), pk=playlist_id)

        applied_state = False
        if not podcast_only:
            existing = UserPlaybackState.objects.filter(user=request.user).first()
            if existing is None or recorded_dt >= existing.recorded_at:
                UserPlaybackState.objects.update_or_create(
                    user=request.user,
                    defaults={
                        'track': track,
                        'last_played_position': position,
                        'playlist': playlist,
                        'shuffle': shuffle,
                        'recorded_at': recorded_dt,
                    }
                )
                applied_state = True

        # Last-played timestamp only ever moves forward.
        last_played, created = UserTrackLastPlayed.objects.get_or_create(
            user=request.user,
            track=track,
            defaults={'last_played': recorded_dt}
        )
        if not created and recorded_dt > last_played.last_played:
            last_played.last_played = recorded_dt
            last_played.save(update_fields=['last_played'])

        applied_podcast = False
        if track.type == 'podcast':
            existing_progress = PodcastProgress.objects.filter(user=request.user, track=track).first()
            if existing_progress is None or recorded_dt >= existing_progress.recorded_at:
                PodcastProgress.objects.update_or_create(
                    user=request.user,
                    track=track,
                    defaults={'position': position, 'recorded_at': recorded_dt}
                )
                applied_podcast = True

        return JsonResponse({
            'status': 'success',
            'applied_state': applied_state,
            'applied_podcast': applied_podcast,
        })
    except json.JSONDecodeError:
        return JsonResponse({'status': 'error', 'message': 'Invalid JSON'}, status=400)
    except Exception as e:
        logging.exception("Error updating playback state")
        return JsonResponse({'status': 'error', 'message': str(e)}, status=500)


@login_required
def playlist_tracks_api(request, playlist_id):
    playlist = get_object_or_404(_accessible_playlists(request.user), pk=playlist_id)
    items = playlist.playlistitem_set.select_related('track').order_by('order')
    track_ids = [item.track.id for item in items]

    podcast_progress = PodcastProgress.objects.filter(user=request.user, track_id__in=track_ids)
    podcast_progress_map = {p.track_id: p.position for p in podcast_progress}

    tracks_data = []
    for item in items:
        track = item.track
        tracks_data.append({
            'id': track.id,
            'name': track.name,
            'artist': track.artist,
            'stream_url': request.build_absolute_uri(reverse('stream_track', args=[track.id])),
            'icon_url': request.build_absolute_uri(track.icon.url) if track.icon else None,
            'type': track.type,
            'duration': track.duration,
            'position': podcast_progress_map.get(track.id, 0)
        })
    return JsonResponse(tracks_data, safe=False)

@login_required
@require_POST
def delete_bookmark(request, bookmark_id):
    bookmark = get_object_or_404(Bookmark, pk=bookmark_id, user=request.user)
    bookmark.delete()
    return JsonResponse({'status': 'success', 'message': 'Bookmark deleted.'})


@login_required
@require_POST
def play_bookmark(request, bookmark_id):
    bookmark = get_object_or_404(Bookmark, pk=bookmark_id, user=request.user)

    if not bookmark.track:
        return JsonResponse({'status': 'error', 'message': 'Bookmark has no associated track.'}, status=404)

    playback_state, _ = UserPlaybackState.objects.update_or_create(
        user=request.user,
        defaults={
            'track': bookmark.track,
            'last_played_position': bookmark.position,
            'playlist': bookmark.playlist,
            'shuffle': bookmark.shuffle,
            'recorded_at': timezone.now(),
        }
    )

    playback_state_data = {
        'trackId': playback_state.track.id,
        'trackName': playback_state.track.name,
        'trackArtist': playback_state.track.artist or 'No artist',
        'trackIcon': request.build_absolute_uri(playback_state.track.icon.url) if playback_state.track.icon else None,
        'trackStreamUrl': request.build_absolute_uri(reverse('stream_track', args=[playback_state.track.id])),
        'position': playback_state.last_played_position,
        'trackType': playback_state.track.type,
        'playlist': {
            'id': playback_state.playlist.id,
            'name': playback_state.playlist.name
        } if playback_state.playlist else None,
        'shuffle': playback_state.shuffle,
    }

    return JsonResponse({
        'status': 'success',
        'message': 'Playback state updated.',
        'playback_state': playback_state_data
    })


@login_required
@require_POST
def create_bookmark(request):
    form = BookmarkForm(request.POST)
    if form.is_valid():
        try:
            playback_state = UserPlaybackState.objects.get(user=request.user)
            bookmark = form.save(commit=False)
            bookmark.user = request.user
            bookmark.track = playback_state.track
            bookmark.position = playback_state.last_played_position
            bookmark.shuffle = playback_state.shuffle
            bookmark.playlist = playback_state.playlist
            bookmark.save()

            bookmark_item_html = render_to_string(
                'player/partials/bookmark_item.html',
                {'bookmark': bookmark}
            )

            return JsonResponse({
                'status': 'success',
                'message': 'Bookmark created.',
                'bookmark_item_html': bookmark_item_html,
            })
        except UserPlaybackState.DoesNotExist:
            return JsonResponse({'status': 'error', 'message': 'No current playback state to bookmark.'}, status=404)
    else:
        return JsonResponse({'status': 'error', 'errors': form.errors}, status=400)


@login_required
def search_transcripts(request):
    query = request.GET.get('q')
    playlist_id = request.GET.get('playlist_id')
    if not query or len(query) < 2:
        return JsonResponse([], safe=False)

    # Filter transcripts the user can reach: their own tracks, or tracks in a
    # playlist they have been granted access to.
    transcripts_query = Transcript.objects.filter(
        models.Q(track__owner=request.user) |
        models.Q(track__playlists__accessors=request.user),
        content__icontains=query,
    ).distinct()

    if playlist_id:
        transcripts_query = transcripts_query.filter(track__playlistitem__playlist_id=playlist_id)

    results = []
    # Limit to top 5 transcripts to avoid excessive SRT parsing in one request
    # or we can parse all but limit the total number of segments.
    for transcript in transcripts_query.select_related('track')[:10]:
        try:
            subs = pysrt.from_string(transcript.content)
            for sub in subs:
                if query.lower() in sub.text.lower():
                    results.append({
                        'track_id': transcript.track.id,
                        'track_name': transcript.track.name,
                        'track_artist': transcript.track.artist,
                        'track_icon': request.build_absolute_uri(transcript.track.icon.url) if transcript.track.icon else None,
                        'track_stream_url': request.build_absolute_uri(reverse('stream_track', args=[transcript.track.id])),
                        'track_type': transcript.track.type,
                        'track_duration': transcript.track.duration,
                        'start_time': sub.start.ordinal / 1000.0,
                        'text': sub.text.replace('\n', ' '),
                        'start_time_formatted': str(sub.start).split(',')[0] # HH:MM:SS
                    })
                    if len(results) >= 20: # Limit total results
                        break
            if len(results) >= 20:
                break
        except Exception as e:
            logging.error(f"Error parsing transcript {transcript.id}: {e}")

    return JsonResponse(results, safe=False)


@login_required
def stream_track(request, track_id):
    # The owner can stream any of their tracks; accessors can stream tracks
    # that belong to a playlist they have been granted access to.
    track = get_object_or_404(
        Track.objects.filter(
            models.Q(owner=request.user) |
            models.Q(playlists__accessors=request.user)
        ).distinct(),
        pk=track_id,
    )
    path = track.file.path
    content_type, _ = mimetypes.guess_type(path)
    content_type = content_type or 'application/octet-stream'

    accel_prefix = settings.MEDIA_ACCEL_REDIRECT_PREFIX
    if accel_prefix:
        # nginx serves the file (with Range support) from an internal location.
        response = HttpResponse(content_type=content_type)
        response['X-Accel-Redirect'] = accel_prefix + quote(track.file.name)
        return response

    size = os.path.getsize(path)
    range_header = request.META.get('HTTP_RANGE', '').strip()
    range_match = range_re.match(range_header)
    print("Range header raw:", request.META.get('HTTP_RANGE'))
    print("Range regex match:", bool(range_match))

    if range_match:
        first_byte, last_byte = range_match.groups()
        first_byte = int(first_byte) if first_byte else 0
        last_byte = int(last_byte) if last_byte else size - 1
        if last_byte >= size:
            last_byte = size - 1
        length = last_byte - first_byte + 1

        # Use the custom RangeFileWrapper for ranged requests
        f = open(path, 'rb')
        response = StreamingHttpResponse(RangeFileWrapper(f, offset=first_byte, length=length), status=206, content_type=content_type)
        response['Content-Length'] = str(length)
        response['Content-Range'] = f'bytes {first_byte}-{last_byte}/{size}'
    else:
        # Use StreamingHttpResponse for non-range requests as well for consistency
        response = StreamingHttpResponse(open(path, 'rb'), content_type=content_type)
        response['Content-Length'] = str(size)

    response['Accept-Ranges'] = 'bytes'
    return response
