from django.db import migrations, models


class Migration(migrations.Migration):
    """Adds the 'audiobook' track type. Choices only: no database change."""

    dependencies = [
        ("player", "0023_deduped_image_storage"),
    ]

    operations = [
        migrations.AlterField(
            model_name="track",
            name="type",
            field=models.CharField(
                choices=[("song", "Song"), ("podcast", "Podcast"), ("audiobook", "Audiobook")],
                max_length=10,
            ),
        ),
    ]
