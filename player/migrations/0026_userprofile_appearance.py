import player.storage
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('player', '0025_userprofile_avatar'),
    ]

    operations = [
        migrations.AddField(
            model_name='userprofile',
            name='appearance',
            field=models.JSONField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='userprofile',
            name='background',
            field=models.ImageField(blank=True, null=True, storage=player.storage.background_storage, upload_to='backgrounds/'),
        ),
    ]
