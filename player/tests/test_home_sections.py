from .utils import ApiTestCase

URL = '/api/profile/home/'


class HomeSectionsTests(ApiTestCase):
    def setUp(self):
        self.client.force_login(self.make_user())

    def put(self, data):
        return self.client.put(URL, data, content_type='application/json')

    def test_saves_the_arrangement(self):
        arrangement = {'order': ['songs', 'continue'], 'hidden': ['added']}
        self.assertEqual(self.put(arrangement).json()['user']['home_sections'], arrangement)
        self.assertEqual(self.client.get('/api/session/').json()['user']['home_sections'], arrangement)

    def test_rejects_other_shapes(self):
        self.assertEqual(self.put({'order': 'songs', 'hidden': []}).status_code, 400)
        self.assertEqual(self.put({'order': [1], 'hidden': []}).status_code, 400)
