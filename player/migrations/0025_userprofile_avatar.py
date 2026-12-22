import player.storage
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('player', '0024_track_type_audiobook'),
    ]

    operations = [
        migrations.AddField(
            model_name='userprofile',
            name='avatar',
            field=models.ImageField(blank=True, null=True, storage=player.storage.deduped_storage, upload_to='avatars/'),
        ),
    ]
