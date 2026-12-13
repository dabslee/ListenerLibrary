from django import template

register = template.Library()

@register.filter
def format_duration(seconds):
    if seconds is None:
        return "0:00"
    seconds = int(seconds)
    hours = seconds // 3600
    minutes = (seconds % 3600) // 60
    seconds = seconds % 60
    if hours > 0:
        return f'{hours}:{minutes:02}:{seconds:02}'
    return f'{minutes}:{seconds:02}'

@register.filter
def format_bytes(value):
    if value is None:
        return "0 B"
    if value < 1024:
        return f"{value} B"
    elif value < 1024**2:
        return f"{value/1024:.1f} KB"
    elif value < 1024**3:
        return f"{value/1024**2:.1f} MB"
    else:
        return f"{value/1024**3:.1f} GB"

@register.filter
def elided_pages(page, on_each_side=1):
    """Page numbers to show for a Page: the first and last, a window around
    the current one, and Paginator.ELLIPSIS for the gaps."""
    return page.paginator.get_elided_page_range(page.number, on_each_side=int(on_each_side), on_ends=1)
