/**
 * PLAN MY TRIP - the attraction corpus.
 *
 * OWNER 3 Dec: "hume itinerary ke liye google ai ki kya jaroorat hai humere system ko hi itna smart bnao ki ye
 * sb khud kr le". So the itinerary is no longer written by a model: this file is the knowledge the planner
 * uses, and the planner is plain, reviewable code over it.
 *
 * Rules this corpus follows:
 *  - only real, well-known places and attractions. Nothing invented, no invented opening hours, no prices
 *    (they change and we cannot verify them per date);
 *  - "hours" is a typical visit length, which is stable enough to plan a day around;
 *  - "area" groups attractions so a day does not zig-zag across a city;
 *  - a place with no entry here still gets an honest plan (see itinerary.ts), it just does not get named
 *    venues it cannot vouch for.
 */
import { WORLD_PLACES } from './attractionsWorld';

export type AttractionKind = 'sight' | 'nature' | 'beach' | 'temple' | 'market' | 'museum' | 'show' | 'daytrip' | 'food' | 'walk';

export interface Attraction {
  name: string;
  kind: AttractionKind;
  /** Typical time to spend, in hours. */
  hours: number;
  /** Grouping key so one day stays in one part of the city. */
  area: string;
  /** One factual line: what it is and what the visitor actually does there. */
  note: string;
  /** Best in the evening (markets, shows, nightlife). */
  evening?: boolean;
}

export interface PlaceContent {
  /** How the place is normally described in one line. */
  tagline: string;
  /** Attractions, roughly grouped by area in the order a sensible day would visit them. */
  attractions: Attraction[];
  /** Local specifics worth knowing before paying (transport, tickets, timing). */
  knowBefore: string[];
  /** Typical local transport note. */
  gettingAround: string;
}

const A = (name: string, kind: AttractionKind, hours: number, area: string, note: string, evening = false): Attraction =>
  ({ name, kind, hours, area, note, evening });

export const PLACES: Record<string, PlaceContent> = {
  // ------------------------------------------------------------------ India
  goa: {
    tagline: 'beaches, Portuguese churches and river cruises on the Konkan coast',
    attractions: [
      A('Calangute and Baga beach evening', 'beach', 2, 'North Goa', 'The busiest stretch of North Goa: shacks, water sports and sunset on the sand.', true),
      A('Fort Aguada and the lighthouse', 'sight', 1.5, 'North Goa', '17th-century Portuguese fort at the mouth of the Mandovi, with sea views from the ramparts.'),
      A('Anjuna and Vagator cliffs', 'beach', 3, 'North Goa', 'Rocky headlands, quieter coves and the famous sunset point above Vagator.'),
      A('Old Goa churches (Basilica of Bom Jesus, Se Cathedral)', 'sight', 2, 'Old Goa', 'UNESCO-listed churches from the Portuguese era; the Basilica holds St Francis Xavier\u2019s relics.'),
      A('Mandovi river cruise', 'show', 1.5, 'Panaji', 'Evening boat with Goan folk music and dance on the Mandovi.', true),
      A('Palolem beach', 'beach', 3, 'South Goa', 'Crescent bay in the south with calmer water and a much slower pace.'),
      A('Dudhsagar Falls day trip', 'daytrip', 6, 'Mollem', 'Four-tiered waterfall inside Bhagwan Mahaveer sanctuary; jeep from Mollem, best just after the monsoon.'),
      A('Fontainhas Latin quarter walk', 'walk', 1.5, 'Panaji', 'Colourful Portuguese lanes, bakeries and tiled houses behind Panaji.'),
    ],
    knowBefore: [
      'North Goa is for nightlife and crowds, South Goa for quiet beaches; staying on the wrong side costs hours in traffic.',
      'Water sports and beach shacks are seasonal: several close through the monsoon.',
      'Scooters are the usual way around; carry a licence, a helmet is mandatory.',
    ],
    gettingAround: 'Scooter or self-drive for short hops, app cabs for nights, and a private car for South Goa or Dudhsagar.',
  },
  jaipur: {
    tagline: 'pink sandstone forts, palaces and bazaars',
    attractions: [
      A('Amber Fort and Sheesh Mahal', 'sight', 3, 'Amber', 'Hilltop fort with mirror-work halls and a courtyard view over Maota Lake; a guide adds a lot here.'),
      A('Jal Mahal viewpoint and Nahargarh sunset', 'sight', 2, 'Amber road', 'Photo stop at the water palace, then the ridge fort for sunset over the city.', true),
      A('City Palace and Jantar Mantar', 'sight', 3, 'Walled city', 'The royal residence with its courtyards, next door to the 18th-century stone observatory.'),
      A('Hawa Mahal and Johari Bazaar', 'market', 2, 'Walled city', 'The latticed facade, then the jewellery and textile lanes behind it.'),
      A('Albert Hall Museum', 'museum', 1.5, 'Ram Niwas', 'Indo-Saracenic museum with armour, textiles and miniature paintings.'),
      A('Nahargarh to Jaigarh drive', 'sight', 2, 'Amber hills', 'Jaigarh holds the Jaivana cannon, the largest wheeled cannon ever cast.'),
      A('Chokhi Dhani village evening', 'food', 3, 'Tonk road', 'Rajasthani village-style dinner with folk performances outside the city.', true),
    ],
    knowBefore: [
      'One composite ticket covers Amber, Nahargarh, Jantar Mantar, Hawa Mahal and Albert Hall for two days, which is cheaper than buying each.',
      'Amber Fort is crowded from 10:00; go at opening or after 15:00.',
      'Bazaars close on Sundays in parts of the old city.',
    ],
    gettingAround: 'A car with a driver for the day is the practical choice; the old city is walkable between the palace and Hawa Mahal.',
  },
  udaipur: {
    tagline: 'lakes, palaces and Aravalli views',
    attractions: [
      A('City Palace and Crystal Gallery', 'sight', 3, 'Lake Pichola', 'The Mewar palace complex above the lake, with the crystal collection and lake-facing terraces.'),
      A('Lake Pichola boat to Jagmandir', 'show', 1.5, 'Lake Pichola', 'Boat ride past the Taj Lake Palace to the island garden palace.', true),
      A('Jagdish Temple and Bagore ki Haveli show', 'show', 2, 'Old city', 'Indo-Aryan temple, then the evening Dharohar folk dance in the haveli courtyard.', true),
      A('Saheliyon ki Bari and Fateh Sagar', 'nature', 1.5, 'North Udaipur', 'Royal garden of fountains, then the lake promenade for the sunset.'),
      A('Sajjangarh Monsoon Palace', 'sight', 2, 'Sajjangarh', 'Hilltop palace inside the wildlife sanctuary, best at sunset.', true),
      A('Kumbhalgarh Fort day trip', 'daytrip', 6, 'Rajsamand', 'Hill fort with the second-longest wall in the world, about two hours out of the city.'),
    ],
    knowBefore: [
      'The lake level decides how the boat rides run; in a dry year some piers are closed.',
      'Sajjangarh is inside a sanctuary, so the gate closes before dusk.',
      'Old city lanes are narrow: park outside and walk.',
    ],
    gettingAround: 'A car for the day, plus walking in the old city around Lal Ghat.',
  },
  manali: {
    tagline: 'Himalayan valleys, pine forests and the Atal Tunnel road',
    attractions: [
      A('Hadimba temple and Van Vihar', 'temple', 1.5, 'Old Manali', 'Cedar-wood temple in a deodar grove, next to the town park.'),
      A('Old Manali and Manu temple walk', 'walk', 2, 'Old Manali', 'Cafes along the Manalsu, the stone Manu temple and orchard lanes.', true),
      A('Solang valley', 'nature', 3, 'Solang', 'Open valley for paragliding and zorbing; snow line in winter, meadows in summer.'),
      A('Atal Tunnel and Sissu', 'daytrip', 6, 'Lahaul', 'Drive through the 9 km tunnel into Lahaul for the Chandra river and Sissu waterfall.'),
      A('Jogini falls trek', 'nature', 3, 'Vashisht', 'Short climb from Vashisht village to a twin waterfall above the Beas.'),
      A('Vashisht hot springs', 'nature', 1, 'Vashisht', 'Natural sulphur springs beside the old stone temple.'),
      A('Naggar castle and art gallery', 'museum', 1.5, 'Naggar', 'Himachali castle house with the Roerich art collection and valley views.'),
    ],
    knowBefore: [
      'Atal Tunnel is closed for maintenance on some days and can be shut by snow; check before committing a day.',
      'Solang adventure operators are unregulated: agree the price and the duration before boarding.',
      'Mobile networks are patchy beyond Solang.',
    ],
    gettingAround: 'Taxi unions fix point-to-point fares; a full-day car is usually better value than repeated hops.',
  },
  kerala: {
    tagline: 'backwaters, tea hills and the Malabar coast',
    attractions: [
      A('Alleppey backwater houseboat', 'nature', 20, 'Alappuzha', 'Overnight or day houseboat through the Punnamada and Kuttanad canals, with meals cooked on board.'),
      A('Munnar tea estates and Eravikulam', 'nature', 4, 'Munnar', 'Tea museum, plantation viewpoints and the national park where Nilgiri tahr graze.'),
      A('Thekkady Periyar boat safari', 'nature', 3, 'Thekkady', 'Boat on the Periyar lake through the tiger reserve; early slot has the best sightings.'),
      A('Fort Kochi walk and Chinese fishing nets', 'walk', 2, 'Kochi', 'Dutch and Portuguese lanes, St Francis church, and the cantilevered nets at sunset.', true),
      A('Kathakali performance', 'show', 1.5, 'Kochi', 'Make-up demonstration followed by a classical Kathakali act.', true),
      A('Kovalam and Varkala cliffs', 'beach', 4, 'South coast', 'Lighthouse beach at Kovalam and the cliff-top path at Varkala.'),
    ],
    knowBefore: [
      'Houseboats do not run in some monsoon weeks; the license board suspends them for safety.',
      'Munnar and Thekkady are 4-5 hours apart by road, so give each its own night.',
      'Eravikulam tickets are timed and sell out in season.',
    ],
    gettingAround: 'A car with a driver is standard for the Munnar-Thekkady-Alleppey loop; trains are quick between Kochi and Alappuzha.',
  },
  dubai: {
    tagline: 'desert, skyscrapers and the creek',
    attractions: [
      A('Burj Khalifa At The Top', 'sight', 2, 'Downtown', 'Observation decks on floors 124-125; sunset slots cost more and sell out first.'),
      A('Dubai Mall and fountain show', 'show', 2, 'Downtown', 'Aquarium, ice rink and the fountain choreography every evening.', true),
      A('Desert safari with dune bashing', 'nature', 6, 'Al Marmoom', 'Dune drive, camel ride and a camp dinner; afternoon pickup, back after dark.'),
      A('Old Dubai: souks and abra ride', 'market', 2, 'Deira', 'Gold and spice souks in Deira, cross the creek on a one-dirham abra to Bur Dubai.'),
      A('Dubai Marina and Palm drive', 'walk', 2, 'Marina', 'Marina promenade, then the Palm and Atlantis views from the boardwalk.', true),
      A('Museum of the Future', 'museum', 2, 'Sheikh Zayed road', 'Immersive future-tech exhibits inside the torus building.'),
      A('Abu Dhabi day trip: Sheikh Zayed Grand Mosque', 'daytrip', 8, 'Abu Dhabi', 'About 90 minutes each way; the mosque, Qasr Al Watan and the Corniche.'),
    ],
    knowBefore: [
      'Metro and taxis are cheap and fast; driving yourself adds salik tolls and parking fees.',
      'Dress code at mosques is enforced, women need a scarf and full coverage.',
      'Friday afternoons are quiet: many attractions open late.',
    ],
    gettingAround: 'Metro for Downtown and Marina, taxi for everything else, and a booked car for Abu Dhabi.',
  },
  thailand_bangkok: {
    tagline: 'temples, street food and the Chao Phraya',
    attractions: [
      A('Grand Palace and Wat Phra Kaew', 'temple', 3, 'Rattanakosin', 'The royal complex and the Emerald Buddha; strict dress code, no shorts or sleeveless.'),
      A('Wat Pho reclining Buddha', 'temple', 1.5, 'Rattanakosin', 'The 46 m reclining Buddha and the original Thai massage school next door.'),
      A('Chao Phraya boat to Wat Arun', 'sight', 2, 'Thonburi', 'Cross by ferry to the Temple of Dawn, climb the prang for river views.'),
      A('Chatuchak weekend market', 'market', 3, 'Chatuchak', 'One of the largest markets in the world, open Saturday and Sunday only.'),
      A('Yaowarat Chinatown street food', 'food', 2, 'Chinatown', 'Night-time seafood and noodle stalls along Yaowarat road.', true),
      A('Jim Thompson House', 'museum', 1.5, 'Siam', 'Teak house of the silk trader, with a garden and guided tour.'),
      A('Khao San and Riverside nightlife', 'walk', 2, 'Banglamphu', 'Backpacker strip and riverside bars; a short ride from the old town.', true),
    ],
    knowBefore: [
      'Temples close early afternoon and are strict about shoulders and knees.',
      'Metered taxis refuse the meter in traffic; the BTS and MRT are faster for most hops.',
      'Airport rail link is the quickest way in from Suvarnabhumi.',
    ],
    gettingAround: 'BTS Skytrain and MRT for the city, river boats for the old town, Grab for late nights.',
  },
  thailand_phuket: {
    tagline: 'Andaman beaches, islands and Patong nightlife',
    attractions: [
      A('Phi Phi islands speedboat day', 'daytrip', 8, 'Andaman', 'Maya Bay, Pileh lagoon and Bamboo island; long-tail or speedboat from Rassada pier.'),
      A('Patong beach and Bangla road', 'beach', 3, 'Patong', 'The main beach by day and the busiest night strip after dark.', true),
      A('Big Buddha and Chalong temple', 'temple', 3, 'Chalong', '45 m white marble Buddha on Nakkerd hill with a full bay view.'),
      A('Phang Nga bay and James Bond island', 'daytrip', 8, 'Phang Nga', 'Sea caves and the limestone karst from The Man with the Golden Gun.'),
      A('Old Phuket town walk', 'walk', 2, 'Phuket town', 'Sino-Portuguese shophouses, cafes and Sunday walking street.'),
      A('Kata and Karon viewpoints', 'beach', 3, 'Kata', 'Quieter beaches south of Patong with three-viewpoint lookouts.'),
      A('Simon Cabaret show', 'show', 1.5, 'Patong', 'Long-running cabaret performance on Sirirat road.', true),
    ],
    knowBefore: [
      'Island tours are weather-dependent; the Andaman gets rough from May to October.',
      'Boat tours pick up early (07:00-08:00), so do not plan a late night before one.',
      'Tuk-tuks in Patong quote flat high fares; Grab is usually cheaper.',
    ],
    gettingAround: 'Songthaews and Grab in town, hotel-arranged transfers for the piers.',
  },
  thailand_krabi: {
    tagline: 'limestone cliffs, Railay and island hopping',
    attractions: [
      A('Railay beach by long-tail boat', 'beach', 5, 'Railay', 'Reachable only by boat, with climbing walls and Phra Nang cave beach.'),
      A('Four islands tour', 'daytrip', 7, 'Ao Nang', 'Chicken island, Tup island sandbar and Poda island in one boat loop.'),
      A('Emerald pool and hot springs', 'nature', 4, 'Klong Thom', 'Forest pool fed by a mineral spring, plus the nearby hot spring waterfall.'),
      A('Tiger Cave temple', 'temple', 2.5, 'Krabi town', '1,260 steps to the summit chedi for a 360-degree view of the province.'),
      A('Ao Nang beach and night market', 'market', 2, 'Ao Nang', 'Beachfront strip and the evening food stalls behind it.', true),
      A('Hong islands by kayak', 'nature', 6, 'Hong', 'Lagoon kayaking inside a limestone hong, with snorkelling stops.'),
    ],
    knowBefore: [
      'Railay has no road access: you arrive by long-tail from Ao Nang or Ao Nam Mao.',
      'Long-tail fares are per boat, not per person, so agree before boarding.',
      'Monsoon swell cancels island tours with little notice.',
    ],
    gettingAround: 'Long-tail boats for the beaches, songthaews for Krabi town, a hired car for the inland pools.',
  },
  singapore: {
    tagline: 'gardens, hawker food and a compact, walkable city',
    attractions: [
      A('Gardens by the Bay and Supertree show', 'nature', 3, 'Marina Bay', 'Cloud Forest and Flower Dome conservatories, then the light show after dark.', true),
      A('Marina Bay Sands SkyPark', 'sight', 1.5, 'Marina Bay', 'Observation deck over the bay; the rooftop is the postcard view of the city.'),
      A('Sentosa: cable car and beaches', 'beach', 5, 'Sentosa', 'Cable car across the harbour, Siloso beach and the island attractions.'),
      A('Singapore Zoo or Night Safari', 'nature', 4, 'Mandai', 'Open-concept zoo by day, the world\u2019s first night safari after dark.', true),
      A('Chinatown, Little India and Kampong Glam', 'walk', 3, 'City centre', 'Three heritage quarters with temples, mosques and hawker centres in between.'),
      A('Hawker centre food trail', 'food', 2, 'Maxwell / Lau Pa Sat', 'Maxwell for chicken rice, Lau Pa Sat for satay after sunset.', true),
      A('Botanic Gardens', 'nature', 2, 'Tanglin', 'UNESCO-listed gardens with the National Orchid Garden inside.'),
    ],
    knowBefore: [
      'The MRT covers everything; an EZ-Link or contactless card is all you need.',
      'Chewing gum, jaywalking and eating on the MRT are fined, and it is enforced.',
      'Hawker centres are cash-lite but many stalls still take only cash or local QR.',
    ],
    gettingAround: 'MRT plus walking; taxis are metered and cheap outside peak hours.',
  },
  bali: {
    tagline: 'rice terraces, temples and surf beaches',
    attractions: [
      A('Ubud rice terraces and Monkey Forest', 'nature', 3, 'Ubud', 'Tegallalang terraces and the temple-side forest with long-tailed macaques.'),
      A('Tirta Empul water temple', 'temple', 2, 'Tampaksiring', 'Holy spring where Balinese Hindus perform purification; sarong required.'),
      A('Mount Batur sunrise trek', 'nature', 8, 'Kintamani', 'Pre-dawn climb for sunrise above the caldera; starts around 02:00.', true),
      A('Tanah Lot sea temple', 'temple', 2, 'Tabanan', 'Temple on a rock at the waterline, best at sunset.', true),
      A('Seminyak beach and beach clubs', 'beach', 3, 'Seminyak', 'Surf and sunset on the west coast, with the beach clubs behind.', true),
      A('Nusa Penida day trip', 'daytrip', 10, 'Nusa Penida', 'Fast boat to Kelingking beach and Angel\u2019s Billabong; a long, hot day.'),
      A('Uluwatu temple and kecak dance', 'show', 3, 'Uluwatu', 'Cliff temple with the fire-lit kecak performance at dusk.', true),
    ],
    knowBefore: [
      'Ubud to Seminyak is 60-90 minutes in traffic: do not plan them on the same day.',
      'Temple visits need a sarong; most sites rent one.',
      'Nusa Penida boats are weather-dependent and the roads there are rough.',
    ],
    gettingAround: 'A private driver for full days; Grab and Gojek are restricted in some areas.',
  },
  vietnam_hanoi: {
    tagline: 'old-quarter lanes, lakes and limestone bays',
    attractions: [
      A('Old Quarter walking loop', 'walk', 3, 'Hoan Kiem', '36 guild streets around Hoan Kiem lake, with the weekend night market.', true),
      A('Ho Chi Minh mausoleum and One Pillar pagoda', 'sight', 2, 'Ba Dinh', 'Mausoleum, presidential palace and the pagoda on a single stone pillar.'),
      A('Temple of Literature', 'temple', 1.5, 'Dong Da', 'Vietnam\u2019s first university, built in 1070.'),
      A('Halong Bay overnight cruise', 'daytrip', 24, 'Halong', 'Limestone karsts, cave visit and kayaking; an overnight is worth the drive.'),
      A('Train street and egg coffee', 'food', 1.5, 'Old Quarter', 'The narrow railway lane and the city\u2019s signature egg coffee.', true),
      A('Ninh Binh day trip', 'daytrip', 9, 'Ninh Binh', 'Rowboat through Trang An caves and the Hang Mua viewpoint steps.'),
    ],
    knowBefore: [
      'Halong and Ninh Binh are each 2-3 hours out; pick one, not both, in a short trip.',
      'Crossing the road is a matter of walking steadily; traffic flows around you.',
      'The mausoleum closes on some weekdays and for annual maintenance.',
    ],
    gettingAround: 'Grab for short trips, a booked car for Halong or Ninh Binh, walking in the old quarter.',
  },
  // ------------------------------------------------------- India: more cities
  jaisalmer: {
    tagline: 'sandstone havelis, a living fort and the Thar desert',
    attractions: [
      A('Jaisalmer fort (Sonar Quila)', 'sight', 2.5, 'Fort', 'A living fort with havelis, Jain temples and shops inside the walls.'),
      A('Patwon ki Haveli and Nathmal ki Haveli', 'sight', 1.5, 'Fort lanes', 'The merchant mansions the city is famous for: carved balconies and painted interiors.'),
      A('Gadisar lake at sunrise', 'nature', 1, 'Gadisar', 'Old reservoir with temples and migratory birds; calm and empty early.'),
      A('Sam sand dunes camel safari', 'nature', 4, 'Sam', 'Dune ride and sunset about 40 km out, usually bundled with folk music and dinner.', true),
      A('Kuldhara abandoned village', 'sight', 1.5, 'Kuldhara', 'The empty 13th-century village on the way to the dunes.'),
      A('Bada bagh cenotaphs', 'sight', 1, 'Bada bagh', 'Royal chhatris on a ridge, best in late light.', true),
    ],
    knowBefore: [
      'The desert safari leaves mid-afternoon: do not plan a fort visit right before it.',
      'Summer afternoons cross 45C; sightseeing is best before 11:00 and after 16:00.',
      'Fort entry is free but the havelis and Jain temples charge separately.',
    ],
    gettingAround: 'Walking inside the fort, a car for Sam and Kuldhara.',
  },
  jodhpur: {
    tagline: 'the blue city under Mehrangarh',
    attractions: [
      A('Mehrangarh fort', 'sight', 3, 'Fort', 'One of India\u2019s best-kept forts, with the audio guide and the ramparts over the blue rooftops.'),
      A('Jaswant Thada', 'sight', 1, 'Fort road', 'Marble cenotaphs beside a small lake below the fort.'),
      A('Sardar market and clock tower', 'market', 1.5, 'Old city', 'Spice and textile market under the clock tower; try the makhaniya lassi.', true),
      A('Toorji ka Jhalra stepwell', 'sight', 1, 'Old city', 'Restored sandstone stepwell with cafes around it.', true),
      A('Blue city walk', 'walk', 2, 'Navchokiya', 'Lanes of indigo houses below the fort; ask before photographing doorways.'),
      A('Osian temples day trip', 'daytrip', 5, 'Osian', '8th-century Jain and Brahmanical temples in the desert, an hour and a half out.'),
    ],
    knowBefore: [
      'Mehrangarh needs 2-3 hours; the lift saves the climb but the ramps are the interesting part.',
      'The blue lanes are residential: keep noise down and ask before photos.',
      'Osian is best in the morning before the heat.',
    ],
    gettingAround: 'Auto-rickshaw in the old city, a car for Osian.',
  },
  rishikesh: {
    tagline: 'the Ganga, yoga ashrams and rafting',
    attractions: [
      A('Triveni ghat evening aarti', 'show', 1, 'Rishikesh town', 'Lamps floated on the Ganga at dusk, with kirtan on the steps.', true),
      A('Laxman Jhula and Ram Jhula walk', 'walk', 2, 'Tapovan', 'The two suspension bridges and the ashrams on either bank.'),
      A('White-water rafting, Shivpuri to Rishikesh', 'nature', 4, 'Shivpuri', 'Grade 3-4 rapids over 16 km; operators run from September to June.'),
      A('Beatles Ashram (Chaurasi Kutia)', 'sight', 1.5, 'Swarg Ashram', 'The abandoned meditation domes covered in graffiti, where the Beatles stayed in 1968.'),
      A('Neelkanth Mahadev temple', 'temple', 3, 'Pauri road', 'Hill temple 32 km up, through forest roads.'),
      A('Kunjapuri sunrise', 'nature', 3, 'Kunjapuri', 'Short trek or drive for sunrise over the Himalayan foothills.', true),
    ],
    knowBefore: [
      'Rafting stops in the monsoon (July-August) when the river is unsafe.',
      'Rishikesh is vegetarian and alcohol-free by law.',
      'The two bridges are pedestrian only; vehicles take the bypass.',
    ],
    gettingAround: 'Walking between Tapovan and Ram Jhula, shared autos for the town, a car for Neelkanth.',
  },
  amritsar: {
    tagline: 'the Golden Temple, Punjabi food and the border ceremony',
    attractions: [
      A('Golden Temple and langar', 'temple', 3, 'Golden Temple', 'The Harmandir Sahib at dawn or after dark; the langar serves free meals to everyone.'),
      A('Jallianwala Bagh', 'sight', 1, 'Golden Temple', 'The 1919 massacre memorial next to the temple complex.'),
      A('Wagah border ceremony', 'show', 3, 'Attari', 'The evening flag-lowering at the India-Pakistan gate, 30 km out; leave by 15:00.', true),
      A('Partition Museum', 'museum', 1.5, 'Town hall', 'Oral histories and objects from the 1947 partition.'),
      A('Food walk: kulcha, lassi, jalebi', 'food', 2, 'Old city', 'Kesar da Dhaba, Gian Chand lassi and the jalebiwala near the temple.', true),
      A('Gobindgarh fort', 'sight', 2, 'Lohgarh', 'Restored Sikh fort with live shows and a bhangra performance.'),
    ],
    knowBefore: [
      'Head covering and bare feet are required at the Golden Temple; free lockers are at the entrance.',
      'Wagah seating fills early: carry ID and expect a queue.',
      'Winter mornings are foggy enough to delay flights and trains.',
    ],
    gettingAround: 'Autos and e-rickshaws in the old city, a booked cab for Wagah.',
  },
  shimla: {
    tagline: 'the mall road, deodar ridges and toy-train tracks',
    attractions: [
      A('The Ridge and Mall road', 'walk', 2, 'Shimla', 'The pedestrian spine of the town, with Christ Church at the high point.', true),
      A('Jakhoo temple', 'temple', 1.5, 'Jakhoo hill', 'The highest point in Shimla, with the giant Hanuman statue and the macaques.'),
      A('Kufri and Green Valley', 'nature', 3, 'Kufri', 'Viewpoints and pony rides on the ridge road; snow in winter.'),
      A('Kalka-Shimla toy train', 'nature', 5, 'Kalka', 'UNESCO narrow-gauge line through 102 tunnels; book the first-class coach.'),
      A('Viceregal lodge', 'museum', 1.5, 'Observatory hill', 'The colonial summer residence where the 1945 Simla conference was held.'),
      A('Chail day trip', 'daytrip', 5, 'Chail', 'The world\u2019s highest cricket ground and a quiet deodar forest, an hour and a half out.'),
    ],
    knowBefore: [
      'Cars cannot reach Mall road: park below and walk or take the lift.',
      'The toy train from Kalka takes 5 hours; many people do only the Shimla end.',
      'Macaques snatch food and glasses on Jakhoo hill.',
    ],
    gettingAround: 'Everything on foot around the Ridge; a taxi for Kufri and Chail.',
  },
  darjeeling: {
    tagline: 'tea gardens, the toy train and Kanchenjunga at dawn',
    attractions: [
      A('Tiger Hill sunrise', 'nature', 3, 'Tiger Hill', 'Leave by 04:00 for the Kanchenjunga sunrise; the Everest tip shows on clear days.', true),
      A('Darjeeling Himalayan Railway joy ride', 'nature', 2, 'Ghum', 'Steam-hauled loop to Ghum and back, the UNESCO toy train.'),
      A('Happy Valley tea estate', 'nature', 1.5, 'Happy Valley', 'Working garden with a plucking walk and a tasting room.'),
      A('Peace Pagoda and Batasia loop', 'temple', 1.5, 'Ghum road', 'Japanese pagoda above the town, and the war memorial garden loop.'),
      A('Mall road and Chowrasta', 'walk', 2, 'Chowrasta', 'The promenade with bookshops, bakeries and pony rides.', true),
      A('Mirik lake day trip', 'daytrip', 6, 'Mirik', 'Summit lake, orange orchards and the Nepal border road.'),
    ],
    knowBefore: [
      'Tiger Hill needs a 04:00 start and a clear morning; the view is never guaranteed.',
      'Toy train tickets sell out in season: book the Ghum joy ride early.',
      'Landslides close the hill road in the monsoon; keep a buffer day.',
    ],
    gettingAround: 'Walking in town, shared jeeps for the estates, a booked cab for Mirik.',
  },
  hampi: {
    tagline: 'Vijayanagara ruins across a boulder landscape',
    attractions: [
      A('Virupaksha temple and Hampi bazaar', 'temple', 2, 'Hampi village', 'The working temple at the centre of the old capital, with the bazaar street in front.'),
      A('Vittala temple and the stone chariot', 'sight', 2, 'Vittala', 'The chariot and the musical pillars; the icon on the old notes.'),
      A('Matanga hill sunrise', 'nature', 2, 'Hampi village', 'Short climb for the best view over the ruins and the Tungabhadra.', true),
      A('Royal enclosure and stepped tank', 'sight', 2, 'Kamalapuram', 'The queen\u2019s bath, the mahanavami platform and the symmetric stepwell.'),
      A('Coracle ride and Anegundi', 'nature', 3, 'Tungabhadra', 'Coracle across the river to the older village and the Hanuman temple.'),
      A('Lotus mahal and elephant stables', 'sight', 1.5, 'Zenana', 'Indo-Islamic pavilions in the royal centre.'),
    ],
    knowBefore: [
      'The site is huge: rent a cycle or a scooter, or book a car for the day.',
      'Sunrise and sunset are the only comfortable hours in summer.',
      'Hampi village and Kamalapuram are 4 km apart; stay near the side you plan to start from.',
    ],
    gettingAround: 'Bicycle or scooter inside the ruins, coracle to cross the river.',
  },
  mysore: {
    tagline: 'the palace, sandalwood and a very walkable centre',
    attractions: [
      A('Mysore palace', 'sight', 2.5, 'Palace', 'The Wodeyar palace, lit with 97,000 bulbs on Sunday evenings.', true),
      A('Chamundi hill and Nandi', 'temple', 2, 'Chamundi', 'Hill temple with the monolithic Nandi bull halfway up.'),
      A('Devaraja market', 'market', 1.5, 'Old city', 'Flowers, sandalwood and kumkum in the old market hall.'),
      A('Brindavan gardens', 'nature', 2, 'Krishnarajasagara', 'Terraced gardens below the dam with a musical fountain in the evening.', true),
      A('Srirangapatna day trip', 'daytrip', 5, 'Srirangapatna', 'Tipu Sultan\u2019s island capital, the fort and the Ranganathaswamy temple.'),
      A('St Philomena\u2019s church and Mysore zoo', 'sight', 2, 'City', 'Neo-gothic cathedral and one of India\u2019s oldest zoos, next to each other.'),
    ],
    knowBefore: [
      'The palace is busiest on Sunday evening when it is illuminated; go early for the interior.',
      'Shoes are not allowed inside the palace: there is a cloakroom at the gate.',
      'Brindavan gardens fountain timings change by season.',
    ],
    gettingAround: 'Autos in the city, a booked cab for Srirangapatna and Brindavan.',
  },
  pondicherry: {
    tagline: 'French quarter lanes, Auroville and the sea',
    attractions: [
      A('White town heritage walk', 'walk', 2, 'White town', 'Mustard-yellow villas, the promenade and the French consulate lanes.'),
      A('Promenade beach and Rock beach', 'walk', 1.5, 'Promenade', 'The sea road closes to traffic in the evening; the Gandhi statue and the pier.', true),
      A('Sri Aurobindo ashram and Auroville', 'sight', 3, 'Auroville', 'The ashram in town and the Matrimandir at Auroville, 12 km out; book the Matrimandir viewing pass.'),
      A('Paradise beach ferry', 'beach', 3, 'Chunnambar', 'Boat from Chunnambar backwater to a clean sand spit.'),
      A('Auroville bakery and cafes', 'food', 2, 'Auroville', 'Sourdough, organic farms and the solar kitchen.'),
      A('Marina and Old Port', 'sight', 1.5, 'Old port', 'The old harbour, customs house and the fishermen\u2019s quarter.'),
    ],
    knowBefore: [
      'The Matrimandir viewing needs a booked slot a day ahead.',
      'Alcohol is cheaper here than in Tamil Nadu generally, but closing days are enforced.',
      'The promenade is vehicle-free from 18:00.',
    ],
    gettingAround: 'Cycle or scooter for White town, a cab for Auroville and Chunnambar.',
  },
  kochi: {
    tagline: 'Fort Kochi, backwater ferries and Kerala\u2019s food',
    attractions: [
      A('Fort Kochi walk and Chinese fishing nets', 'walk', 2, 'Fort Kochi', 'Dutch and Portuguese lanes, St Francis church and the cantilevered nets at sunset.', true),
      A('Mattancherry palace and Jew town', 'museum', 2, 'Mattancherry', 'Murals in the Dutch palace, then the spice lanes and the Pardesi synagogue.'),
      A('Kathakali performance', 'show', 1.5, 'Fort Kochi', 'Make-up demonstration then the dance-drama; several venues run nightly.', true),
      A('Fort Kochi to Ernakulam ferry', 'walk', 1, 'Harbour', 'The public ferry is the cheapest harbour cruise in India.'),
      A('Alleppey backwater day cruise', 'daytrip', 8, 'Alappuzha', 'Day boat through the Kuttanad canals with lunch on board.'),
      A('Kerala cooking class', 'food', 3, 'Fort Kochi', 'Fish moilee and appam with a local host; most run in the afternoon.'),
    ],
    knowBefore: [
      'The synagogue and palace close on Fridays and Saturdays respectively for worship.',
      'Ferries stop around 20:00; plan the return from Ernakulam accordingly.',
      'Monsoon brings heavy rain from June to August.',
    ],
    gettingAround: 'Walking in Fort Kochi, public ferries to Ernakulam, a cab for Alappuzha.',
  },
  munnar: {
    tagline: 'tea estates, viewpoints and Anamudi',
    attractions: [
      A('Eravikulam national park', 'nature', 3, 'Rajamalai', 'Home of the Nilgiri tahr; tickets are timed and the park closes in calving season.'),
      A('Tea museum and factory tour', 'museum', 2, 'Munnar town', 'How leaf becomes tea, in a working estate factory.'),
      A('Top station viewpoint', 'nature', 2, 'Top station', 'The highest point on the Munnar-Kodaikanal ridge, above the cloud line.'),
      A('Mattupetty dam and echo point', 'nature', 2, 'Mattupetty', 'Boat rides on the reservoir and the echo point nearby.'),
      A('Attukal and Chinnakanal waterfalls', 'nature', 2, 'Munnar road', 'Roadside falls, strongest just after the monsoon.'),
      A('Kolukkumalai sunrise jeep', 'daytrip', 5, 'Kolukkumalai', 'Jeep up to the world\u2019s highest tea estate for sunrise.', true),
    ],
    knowBefore: [
      'Eravikulam needs an online slot and closes during the tahr calving season.',
      'Hill roads are slow: 40 km can take 90 minutes.',
      'Nights get cold; most hotels have no heating.',
    ],
    gettingAround: 'A car with a driver is the only practical option; jeeps for Kolukkumalai.',
  },
  mumbai: {
    tagline: 'sea face, colonial south and street food',
    attractions: [
      A('Gateway of India and Colaba causeway', 'sight', 2, 'Colaba', 'The arch on the harbour, then the street market behind it.'),
      A('Elephanta caves ferry', 'daytrip', 4, 'Harbour', 'Hour-long boat to the rock-cut Shiva caves; closed on Mondays.'),
      A('Marine Drive and Girgaum chowpatty', 'walk', 2, 'Marine Drive', 'The queen\u2019s necklace curve at sunset, then beach food stalls.', true),
      A('Chhatrapati Shivaji Maharaj Vastu Sangrahalaya', 'museum', 2, 'Fort', 'The main city museum, next to the UNESCO-listed railway terminus.'),
      A('Dharavi and Dhobi Ghat walk', 'walk', 2, 'Mahim', 'Guided walk through the workshops; book with a community-run operator.'),
      A('Bandra: street art and Bandstand', 'walk', 2, 'Bandra', 'Chapel road murals, Bandstand promenade and the Bandra-Worli sea link view.'),
      A('Sanjay Gandhi national park and Kanheri caves', 'nature', 4, 'Borivali', 'Forest inside the city with 2nd-century Buddhist caves.'),
    ],
    knowBefore: [
      'The local trains are the fastest way across the city but avoid 08:00-11:00 and 17:00-20:00.',
      'Elephanta boats do not run on Mondays.',
      'South Mumbai to Bandra is 45-75 minutes by road at most times.',
    ],
    gettingAround: 'Local trains and the metro for distance, app cabs for door to door.',
  },
  delhi: {
    tagline: 'Mughal monuments, bazaars and Lutyens boulevards',
    attractions: [
      A('Red Fort and Chandni Chowk', 'sight', 3, 'Old Delhi', 'Shahjahanabad\u2019s fort, then the lanes of Chandni Chowk by cycle rickshaw.'),
      A('Jama Masjid and Karim\u2019s', 'food', 2, 'Old Delhi', 'One of India\u2019s largest mosques, with the Mughlai restaurants behind it.', true),
      A('Humayun\u2019s tomb and Nizamuddin', 'sight', 2, 'Nizamuddin', 'The garden tomb that prefigured the Taj, beside the Sufi dargah.'),
      A('Qutub Minar', 'sight', 1.5, 'Mehrauli', '73 m victory tower from 1193, with the Iron Pillar in the courtyard.'),
      A('India Gate and Kartavya Path', 'walk', 1.5, 'Central Delhi', 'The war memorial arch and the broad avenue towards Rashtrapati Bhavan.', true),
      A('Agra day trip: Taj Mahal', 'daytrip', 12, 'Agra', 'Three hours each way by expressway or the Gatimaan express; the Taj is shut on Fridays.'),
      A('Lodhi garden and Khan market', 'nature', 2, 'Lodhi road', 'Lodi-era tombs in a park, then the shops and cafes of Khan market.'),
    ],
    knowBefore: [
      'The Taj Mahal is closed on Fridays, which rules out a Friday Agra day trip.',
      'Metro is the fastest way around and the airport line connects to New Delhi station.',
      'Old Delhi lanes are best done on foot or by cycle rickshaw, not by car.',
    ],
    gettingAround: 'Delhi Metro for most sights, a car for Agra, walking in Old Delhi.',
  },
  agra: {
    tagline: 'the Taj, the fort and a Mughal riverfront',
    attractions: [
      A('Taj Mahal at sunrise', 'sight', 3, 'Tajganj', 'Enter at opening for the smallest crowd and the softest light; closed Fridays.'),
      A('Agra Fort', 'sight', 2, 'Agra Fort', 'Red sandstone fort with the Khas Mahal and a view back to the Taj.'),
      A('Mehtab Bagh sunset view', 'nature', 1.5, 'River bank', 'Mughal garden across the Yamuna with the classic Taj reflection view.', true),
      A('Itmad-ud-Daulah (Baby Taj)', 'sight', 1.5, 'Etmadpur', 'Pietra dura tomb that anticipates the Taj\u2019s inlay work.'),
      A('Fatehpur Sikri day trip', 'daytrip', 5, 'Fatehpur Sikri', 'Akbar\u2019s abandoned capital and the Buland Darwaza, 40 km out.'),
    ],
    knowBefore: [
      'Tickets are timed and the Taj is closed on Fridays.',
      'Touts at the east gate sell overpriced "guide" packages; the ASI ticket counter is the only one.',
      'Fatehpur Sikri needs half a day including the drive.',
    ],
    gettingAround: 'A car for the day; the Taj and fort are close enough to walk between.',
  },
  varanasi: {
    tagline: 'ghats, Ganga aarti and the oldest living city',
    attractions: [
      A('Dashashwamedh ghat Ganga aarti', 'show', 1.5, 'Ghats', 'Evening fire ritual with lamps and chanting, best seen from a boat.', true),
      A('Sunrise boat ride on the Ganga', 'nature', 2, 'Ghats', 'Row past the bathing ghats and the cremation steps at Manikarnika.'),
      A('Kashi Vishwanath temple', 'temple', 2, 'Vishwanath corridor', 'One of the twelve jyotirlingas; security is strict, phones are not allowed.'),
      A('Sarnath', 'sight', 3, 'Sarnath', 'Where the Buddha gave his first sermon: the stupa, museum and ruins.'),
      A('Old city lane walk', 'walk', 2, 'Old city', 'Narrow lanes between the ghats with sweets, silk shops and akharas.'),
    ],
    knowBefore: [
      'Boats are negotiated per boat and per hour; fix the price and the route first.',
      'Photography is restricted at the cremation ghats; ask before raising a camera.',
      'The old city is pedestrian only in parts: park and walk.',
    ],
    gettingAround: 'Walking in the old city, cycle rickshaw for the ring road, a car for Sarnath.',
  },
  indore: {
    tagline: 'street food, Holkar palaces and Malwa day trips',
    attractions: [
      A('Sarafa bazaar night food street', 'food', 2, 'Sarafa', 'The jewellery market becomes a street-food lane after 21:00: jalebi, garadu, sabudana khichdi.', true),
      A('Rajwada palace and Chhatri bagh', 'sight', 2, 'Old city', 'Holkar palace with its seven-storey facade, and the chhatris beside the river.'),
      A('Lal Bagh palace', 'museum', 1.5, 'Lal Bagh', 'Holkar residence with a durbar hall and a collection of European art.'),
      A('Khajrana Ganesh temple', 'temple', 1, 'Khajrana', 'The city\u2019s best-known temple, busy on Wednesdays.'),
      A('Maheshwar and Omkareshwar day trip', 'daytrip', 10, 'Narmada', 'Ahilya fort ghats at Maheshwar and the Om-shaped island temple at Omkareshwar.'),
      A('Patalpani falls', 'nature', 3, 'Mhow road', 'Monsoon waterfall about 35 km out, best from July to September.'),
    ],
    knowBefore: [
      'Sarafa starts late: before 21:00 it is still a jewellery market.',
      'Maheshwar and Omkareshwar are in opposite directions; do them on separate days.',
      'Patalpani has no water outside the monsoon.',
    ],
    gettingAround: 'App cabs in the city, a car for Maheshwar, Omkareshwar or Patalpani.',
  },
  leh: {
    tagline: 'high-altitude desert, monasteries and the Pangong road',
    attractions: [
      A('Acclimatisation day in Leh market', 'walk', 2, 'Leh town', 'Rest on arrival day: the altitude is the plan\u2019s biggest risk, not the sightseeing.'),
      A('Thiksey and Hemis monasteries', 'temple', 4, 'Indus valley', 'Morning prayer at Thiksey, then Hemis, the largest gompa in Ladakh.'),
      A('Shanti Stupa and Leh palace', 'sight', 2, 'Leh town', 'White stupa above the town for sunset, and the ruined Namgyal palace below.', true),
      A('Nubra valley via Khardung La', 'daytrip', 24, 'Nubra', 'Over one of the highest motorable passes to Hunder\u2019s dunes and Diskit monastery; overnight needed.'),
      A('Pangong Tso', 'daytrip', 24, 'Changthang', 'The colour-shifting lake at 4,350 m; an overnight is the only sane way to do it.'),
      A('Magnetic hill and Sangam', 'sight', 3, 'Leh-Kargil road', 'The optical-illusion slope and the Indus-Zanskar confluence.'),
    ],
    knowBefore: [
      'Two full days of acclimatisation before any high pass; AMS is the real risk here.',
      'Inner Line Permits are needed for Nubra, Pangong and Tso Moriri, and are checked at checkpoints.',
      'Most passes close with snow between November and April.',
    ],
    gettingAround: 'A registered taxi or a bike; there is no app cab service, and fuel stops are far apart.',
  },
  andaman: {
    tagline: 'coral reefs, white sand and island hopping',
    attractions: [
      A('Cellular Jail light and sound show', 'show', 2, 'Port Blair', 'The colonial prison museum and the evening history show.', true),
      A('Radhanagar beach, Havelock', 'beach', 4, 'Havelock', 'The island\u2019s best beach for swimming and sunset.'),
      A('Scuba diving at Havelock', 'nature', 4, 'Havelock', 'Beginner dives at Nemo reef and Elephant beach with certified operators.'),
      A('Neil island day trip', 'daytrip', 8, 'Neil', 'Bharatpur beach, the natural rock bridge and Laxmanpur for sunset.'),
      A('Ross island and North Bay', 'daytrip', 6, 'Port Blair', 'Ferry to the British ruins on Ross and snorkelling at North Bay.'),
    ],
    knowBefore: [
      'Ferries between islands sell out in season; book with the ferry operator, not a reseller.',
      'Mobile data is limited on Havelock and Neil, and slow everywhere.',
      'The monsoon (May-September) closes most dive and ferry operations.',
    ],
    gettingAround: 'Ferries between islands, scooters on Havelock, taxis in Port Blair.',
  },
  // --------------------------------------------------- more international
  kathmandu: {
    tagline: 'durbar squares, stupas and the Himalaya on the horizon',
    attractions: [
      A('Swayambhunath stupa', 'temple', 2, 'Swayambhu', 'The monkey temple on a hill with prayer flags and a city-wide view.'),
      A('Pashupatinath and Boudhanath', 'temple', 3, 'East Kathmandu', 'Shiva\u2019s temple on the Bagmati, then the largest stupa in Nepal.'),
      A('Kathmandu durbar square', 'sight', 2, 'Old city', 'Palace square with the Kumari ghar, partly under post-earthquake restoration.'),
      A('Bhaktapur day trip', 'daytrip', 6, 'Bhaktapur', 'Best-preserved medieval square in the valley, with pottery square and Nyatapola.'),
      A('Pokhara and Phewa lake', 'daytrip', 48, 'Pokhara', 'Six hours by road or a short flight; lakeside, Sarangkot sunrise and the Annapurna view.'),
      A('Thamel and momo trail', 'food', 2, 'Thamel', 'The tourist quarter for trekking gear and a plate of buff momos.', true),
    ],
    knowBefore: [
      'Indians do not need a visa, but carry a passport or voter ID.',
      'Pokhara needs at least two nights to be worth the journey.',
      'Air quality in winter can be poor; the mountain views are clearest in autumn.',
    ],
    gettingAround: 'Taxis and Pathao in the valley; a booked car for Bhaktapur and Pokhara.',
  },
  srilanka: {
    tagline: 'hill-country trains, tea estates and fort towns',
    attractions: [
      A('Colombo fort and Galle Face', 'walk', 2, 'Colombo', 'Colonial fort buildings and the seaside green where the city gathers at sunset.', true),
      A('Kandy temple of the tooth', 'temple', 2, 'Kandy', 'The relic temple by the lake, with evening drums.'),
      A('Nuwara Eliya tea estates', 'nature', 3, 'Hill country', 'Tea factory tour and the cool hill town among the plantations.'),
      A('Kandy to Ella train', 'nature', 7, 'Hill country', 'One of the world\u2019s great rail journeys through tea country; book reserved seats early.'),
      A('Galle fort', 'sight', 3, 'Galle', 'Dutch ramparts, lighthouse and boutique lanes inside the walled town.'),
      A('Mirissa whale watching', 'nature', 5, 'Mirissa', 'Blue whales off the south coast, November to April.'),
    ],
    knowBefore: [
      'The Kandy-Ella train sells out weeks ahead for reserved seats; unreserved is crowded but possible.',
      'Whale watching runs only in season and cancels in rough seas.',
      'Tuk-tuk meters are rare: agree the fare first.',
    ],
    gettingAround: 'Trains for the hill country, a hired car with a driver for the rest.',
  },
  maldives: {
    tagline: 'reefs, overwater villas and very little else',
    attractions: [
      A('House reef snorkelling', 'nature', 3, 'Resort reef', 'Most resorts have a house reef: snorkel from the beach, no boat needed.'),
      A('Sandbank picnic', 'beach', 3, 'Lagoon', 'A dhoni takes you to a bare sandbank for a few hours with lunch.'),
      A('Dolphin cruise at sunset', 'nature', 2, 'Lagoon', 'Spinner dolphins are common in the evening channel crossings.', true),
      A('Diving with a certified school', 'nature', 4, 'Resort reef', 'Try-dives for beginners, and manta or wreck dives for certified divers.'),
      A('Male city walk', 'walk', 2, 'Male', 'The old Friday mosque, the fish market and the crowded little capital.'),
    ],
    knowBefore: [
      'Resorts are islands: transfers are by seaplane (daylight only) or speedboat, and are charged separately.',
      'Alcohol is only available on resort islands, not on local islands.',
      'Seaplanes stop at dusk, so a late arrival means an overnight in Male.',
    ],
    gettingAround: 'Resort speedboat or seaplane; there is nothing to drive.',
  },
  istanbul: {
    tagline: 'two continents, Ottoman mosques and the Bosphorus',
    attractions: [
      A('Hagia Sophia and Blue Mosque', 'temple', 3, 'Sultanahmet', 'Byzantine church turned mosque, and the six-minaret Blue Mosque facing it.'),
      A('Topkapi palace', 'museum', 3, 'Sultanahmet', 'Ottoman court with the harem, treasury and the terrace over the Bosphorus.'),
      A('Grand Bazaar and Spice Bazaar', 'market', 2, 'Beyazit', '4,000 shops under painted vaults; the spice bazaar is smaller and easier.'),
      A('Bosphorus cruise', 'show', 2, 'Eminonu', 'Ferry up the strait past the palaces and the Rumeli fortress.', true),
      A('Galata tower and Istiklal street', 'walk', 3, 'Beyoglu', 'Tower view over the Golden Horn, then the pedestrian street down to Taksim.', true),
      A('Basilica cistern', 'sight', 1, 'Sultanahmet', 'The 6th-century underground cistern with the Medusa column bases.'),
      A('Asian side: Kadikoy market', 'food', 3, 'Kadikoy', 'Ferry across for the food market and the Moda seaside walk.'),
    ],
    knowBefore: [
      'Prayer times close the mosques to visitors for about 30 minutes, five times a day.',
      'Buy an Istanbulkart for trams, ferries and buses; taxis are notorious for long routes.',
      'Sultanahmet sights are all within walking distance of each other.',
    ],
    gettingAround: 'Trams and ferries, walking in Sultanahmet, the Marmaray for the Asian side.',
  },
  baku: {
    tagline: 'Caspian waterfront, walled old city and mud volcanoes',
    attractions: [
      A('Icherisheher old city', 'walk', 3, 'Old city', 'Walled medieval core with the Maiden Tower and the Shirvanshah palace.'),
      A('Flame Towers and Highland park', 'sight', 2, 'City centre', 'Funicular up to the viewpoint over the bay, best after dark.', true),
      A('Heydar Aliyev centre', 'museum', 1.5, 'Baku', 'Zaha Hadid\u2019s building, with exhibitions and the classic car display.'),
      A('Gobustan petroglyphs and mud volcanoes', 'daytrip', 5, 'Gobustan', 'Stone-age carvings and bubbling mud craters about an hour out.'),
      A('Fire temple and Yanar Dag', 'daytrip', 4, 'Absheron', 'The Ateshgah fire temple and the permanently burning hillside.'),
      A('Baku boulevard and carpet museum', 'walk', 2, 'Seafront', 'Caspian promenade and the rolled-carpet shaped museum.'),
    ],
    knowBefore: [
      'Indians need an e-visa; apply before booking flights.',
      'The old city is cobbled: shoes matter more than you think.',
      'Yanar Dag burns most strongly in winter or after rain.',
    ],
    gettingAround: 'Bolt and Uber work in the city; a booked car for Gobustan and Absheron.',
  },
  almaty: {
    tagline: 'mountain city with ski slopes above the streets',
    attractions: [
      A('Medeu and Shymbulak cable car', 'nature', 5, 'Medeu', 'Skating rink at 1,700 m, then the gondola up to the Shymbulak ski base.'),
      A('Big Almaty lake', 'nature', 4, 'Trans-Ili Alatau', 'Turquoise alpine reservoir 45 minutes from the city; check the road status.'),
      A('Panfilov park and Zenkov cathedral', 'temple', 1.5, 'City centre', 'Wooden cathedral built without nails, in a park with the war memorial.'),
      A('Green bazaar and Arbat', 'market', 2, 'City centre', 'Spices, dried fruit and horse meat delicacies, then the pedestrian street.', true),
      A('Charyn canyon day trip', 'daytrip', 10, 'Charyn', 'The Valley of Castles, three hours out; a long day but the best landscape near the city.'),
      A('Kok Tobe hill', 'sight', 2, 'Kok Tobe', 'Cable car up for the city panorama and the alpine coaster.', true),
    ],
    knowBefore: [
      'Indians get visa-free entry for short stays, but check the current limit before flying.',
      'Mountain roads close with snow from November; Shymbulak runs on its own season.',
      'English is limited outside hotels: have addresses in Cyrillic.',
    ],
    gettingAround: 'Yandex Go for the city, a booked car for Charyn and Big Almaty lake.',
  },
  tokyo: {
    tagline: 'neighbourhoods, temples and trains that run on time',
    attractions: [
      A('Senso-ji and Nakamise street', 'temple', 2, 'Asakusa', 'Tokyo\u2019s oldest temple, with the souvenir street leading to the gate.'),
      A('Shibuya crossing and Harajuku', 'walk', 3, 'Shibuya', 'The scramble crossing, then Takeshita street and Omotesando.', true),
      A('Meiji shrine and Yoyogi park', 'temple', 2, 'Harajuku', 'Forest shrine in the middle of the city, calm even on weekends.'),
      A('teamLab and Odaiba', 'museum', 2.5, 'Odaiba', 'Immersive digital art, then the bayfront and the rainbow bridge view.', true),
      A('Tsukiji outer market breakfast', 'food', 2, 'Tsukiji', 'Sushi and tamagoyaki stalls from early morning; the outer market still trades.'),
      A('Mount Fuji and Hakone day trip', 'daytrip', 12, 'Hakone', 'Shinkansen to Odawara, then the ropeway and lake; Fuji is visible on clear days.'),
      A('Shinjuku Gyoen and Kabukicho', 'nature', 3, 'Shinjuku', 'Garden by day, the neon grid after dark.', true),
    ],
    knowBefore: [
      'Get a Suica or Pasmo card on arrival; cash is still needed at small shops.',
      'Rush hour on the Yamanote line is genuinely unpleasant between 07:30 and 09:30.',
      'Fuji is only reliably visible in clear winter weather; build the day trip as optional.',
    ],
    gettingAround: 'Trains and the metro for everything; taxis are expensive.',
  },
  paris: {
    tagline: 'boulevards, museums and the river',
    attractions: [
      A('Eiffel Tower', 'sight', 2.5, 'Champ de Mars', 'Book the summit lift online; the stairs to the second floor are cheaper and quicker.'),
      A('Louvre', 'museum', 3, '1st arrondissement', 'Book a timed slot; three hours covers the highlights without exhausting you.'),
      A('Seine river cruise', 'show', 1.5, 'Seine', 'Evening boat past Notre-Dame and the illuminated bridges.', true),
      A('Montmartre and Sacre-Coeur', 'walk', 3, 'Montmartre', 'Steep lanes, the artists\u2019 square and the basilica steps for the city view.', true),
      A('Versailles day trip', 'daytrip', 8, 'Versailles', 'RER C to the palace and gardens; the fountains run on selected days only.'),
      A('Latin quarter and Notre-Dame', 'walk', 2, '5th arrondissement', 'Shakespeare and Company, the restored cathedral and the Seine bookstalls.'),
      A('Marais food walk', 'food', 2.5, 'Marais', 'Falafel on rue des Rosiers, cheese shops and the Place des Vosges.'),
    ],
    knowBefore: [
      'The Louvre closes on Tuesdays, and many museums close one weekday: check before planning.',
      'Museum pass pays off from about four museums.',
      'Pickpocketing is common on metro line 1 and around the tower.',
    ],
    gettingAround: 'Metro and walking; the city is small enough that most days are on foot.',
  },
  london: {
    tagline: 'parks, museums and the Thames',
    attractions: [
      A('Tower of London and Tower bridge', 'sight', 3, 'Tower Hill', 'Crown jewels and the White Tower; the bridge exhibition is next door.'),
      A('British Museum', 'museum', 3, 'Bloomsbury', 'Free entry; the Rosetta stone and the Egyptian galleries are the draw.'),
      A('Westminster and the South Bank walk', 'walk', 3, 'Westminster', 'Big Ben, the abbey exterior, then the riverside walk to the Eye.', true),
      A('Camden and Borough markets', 'market', 3, 'Camden / Borough', 'Street food and vintage stalls; Borough is best on a weekday morning.'),
      A('Windsor or Oxford day trip', 'daytrip', 8, 'Outside London', 'Windsor castle and Eton, or the colleges of Oxford, both under an hour by train.'),
      A('Notting Hill and Portobello road', 'walk', 2, 'Notting Hill', 'Pastel terraces and the antique market on Saturdays.'),
      A('West End show', 'show', 3, 'Soho', 'Book same-day at the TKTS booth for the best prices.', true),
    ],
    knowBefore: [
      'Contactless payment is the cheapest way to travel; a paper ticket costs more.',
      'Most national museums are free, which is the best value in the city.',
      'The Tube stops around midnight, earlier on Sundays.',
    ],
    gettingAround: 'The Tube and walking; buses are slower but you see the city.',
  },
  rome: {
    tagline: 'ruins, piazzas and very good pasta',
    attractions: [
      A('Colosseum and Roman forum', 'sight', 3.5, 'Ancient Rome', 'One combined timed ticket; the arena floor add-on is worth it.'),
      A('Vatican museums and St Peter\u2019s', 'museum', 4, 'Vatican', 'Book the first slot of the day; the Sistine chapel is at the end of the route.'),
      A('Pantheon and Piazza Navona', 'sight', 2, 'Centro storico', 'The intact Roman dome, then the fountains of Navona.'),
      A('Trevi fountain and Spanish steps', 'walk', 1.5, 'Centro storico', 'Best before 08:00 if you want a photo without a crowd.', true),
      A('Trastevere food walk', 'food', 3, 'Trastevere', 'Cacio e pepe, suppli and the evening lanes across the river.', true),
      A('Ostia antica day trip', 'daytrip', 5, 'Ostia', 'Rome\u2019s old port, 30 minutes by train, with mosaics and almost no crowds.'),
    ],
    knowBefore: [
      'The Vatican museums close on Sundays except the last Sunday of the month, which is free and packed.',
      'Fountains and the Colosseum area attract pickpockets; keep bags zipped.',
      'Restaurants with photo menus on the pavement are the tourist trap; walk two streets in.',
    ],
    gettingAround: 'Walking inside the centre, metro and buses for the Vatican and Ostia.',
  },
};

// The world corpus lives in its own file so each stays readable; lookups see one table.
Object.assign(PLACES, WORLD_PLACES);

/** Lookup that tolerates "Bangkok, Thailand", "Phuket (Thailand)" and similar typing. */
export function findPlace(raw: string): PlaceContent | null {
  const key = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!key) return null;
  if (PLACES[key]) return PLACES[key];
  // "bangkok thailand" -> bangkok ; "thailand bangkok" -> bangkok
  const words = key.split(' ');
  for (const w of words) {
    if (PLACES[w]) return PLACES[w];
    const combo = Object.keys(PLACES).find((k) => k.endsWith(`_${w}`));
    if (combo) return PLACES[combo];
  }
  return null;
}

/** Attractions for a place, evening ones last so a day ends with the market or the show. */
export function attractionsFor(raw: string): Attraction[] {
  const p = findPlace(raw);
  if (!p) return [];
  return [...p.attractions].sort((a, b) => Number(!!a.evening) - Number(!!b.evening));
}

export function knowBeforeFor(raw: string): string[] {
  return findPlace(raw)?.knowBefore || [];
}

export function gettingAroundFor(raw: string): string {
  return findPlace(raw)?.gettingAround || '';
}

export function taglineFor(raw: string): string {
  return findPlace(raw)?.tagline || '';
}
