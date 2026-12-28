// REVIEW-B: the measuring set for names in Shielded. Written by hand for the test (not taken from the name lists the
// app ships), 40 people in each of 12 regions, and 300 capitalised words that are not names. Used by
// shieldNames.test.ts, which prints the numbers that go into PROGRESS.md.

export const REGIONS: Record<string, string[]> = {
  'West Africa': ['Tunde Bakare', 'Chinedu Okafor', 'Ngozi Eze', 'Kwame Mensah', 'Akosua Boateng', 'Kofi Asante', 'Abena Owusu', 'Yaw Darko', 'Folake Adeyemi', 'Emeka Nwosu',
    'Chiamaka Obi', 'Babajide Ogunleye', 'Funmilayo Adebayo', 'Ifeoma Chukwu', 'Olumide Balogun', 'Adaeze Okonkwo', 'Moussa Diop', 'Aminata Ndiaye', 'Cheikh Fall', 'Fatou Sow',
    'Ousmane Sarr', 'Mariama Ba', 'Ibrahima Diallo', 'Awa Gueye', 'Seydou Traore', 'Kadiatou Keita', 'Mamadou Coulibaly', 'Efua Quaye', 'Nana Addo', 'Kojo Antwi',
    'Yetunde Afolabi', 'Segun Oladipo', 'Tobenna Anozie', 'Uchenna Ibe', 'Nkechi Agu', 'Oluwaseun Ajayi', 'Temitope Oyelaran', 'Ekow Sackey', 'Adwoa Frimpong', 'Bolaji Akande'],
  'East Africa': ['Wanjiru Kamau', 'Otieno Odhiambo', 'Njeri Mwangi', 'Kipchoge Rotich', 'Achieng Onyango', 'Mutua Musyoka', 'Wairimu Njoroge', 'Barasa Wekesa', 'Chebet Kosgei', 'Nyambura Gitau',
    'Abebe Bekele', 'Tigist Haile', 'Dawit Tesfaye', 'Selamawit Girma', 'Yohannes Alemu', 'Meron Tadesse', 'Hiwot Assefa', 'Getachew Wolde', 'Lemlem Kebede', 'Bereket Mekonnen',
    'Baraka Mushi', 'Neema Massawe', 'Juma Mfinanga', 'Rehema Kimaro', 'Zawadi Lyimo', 'Okello Ochieng', 'Nakato Nansubuga', 'Mugisha Tumusiime', 'Kato Ssempala', 'Namono Achola',
    'Uwase Mukamana', 'Habimana Niyonzima', 'Ayaan Warsame', 'Hodan Farah', 'Abdirahman Jama', 'Faduma Hirsi', 'Ochola Owino', 'Makena Kariuki', 'Kiprono Langat', 'Atieno Adhiambo'],
  'Southern Africa': ['Thabo Nkosi', 'Lindiwe Dlamini', 'Sipho Ndlovu', 'Nomvula Khumalo', 'Bongani Zulu', 'Zanele Mthembu', 'Themba Mahlangu', 'Nandi Ngcobo', 'Lerato Mokoena', 'Tshepo Molefe',
    'Palesa Mofokeng', 'Kagiso Sithole', 'Ayanda Shabalala', 'Mpho Radebe', 'Nokuthula Cele', 'Lwazi Buthelezi', 'Thandeka Mabaso', 'Mandla Hadebe', 'Refilwe Motaung', 'Karabo Phiri',
    'Tendai Moyo', 'Rutendo Chikore', 'Farai Mutasa', 'Chipo Banda', 'Tatenda Makoni', 'Nyasha Mapfumo', 'Mwila Mulenga', 'Chanda Chilufya', 'Thandiwe Mwale', 'Kudzai Chiwenga',
    'Onalenna Seretse', 'Boitumelo Kgosi', 'Naledi Masilela', 'Sibusiso Mkhize', 'Zodwa Nxumalo', 'Vusi Mabuza', 'Busisiwe Zungu', 'Siyabonga Gumede', 'Ntombi Magagula', 'Luyanda Xaba'],
  'Arab world and North Africa': ['Youssef Benali', 'Khadija Amrani', 'Mehdi Bouazza', 'Salma Haddad', 'Karim Mansour', 'Rania Khalil', 'Tariq Nasser', 'Leila Saleh', 'Omar Farouk', 'Nour Hamdan',
    'Ahmed Abdelrahman', 'Mona Elsayed', 'Hossam Fathy', 'Dina Mostafa', 'Walid Shalaby', 'Samira Belkacem', 'Rachid Benmoussa', 'Imane Tazi', 'Hamza Cherkaoui', 'Yasmine Bouzid',
    'Faisal Alotaibi', 'Noura Alqahtani', 'Abdulaziz Alharbi', 'Reem Alshehri', 'Majed Alghamdi', 'Hessa Almansoori', 'Saif Alnuaimi', 'Maryam Alkaabi', 'Bilal Darwish', 'Lina Barakat',
    'Ziad Khoury', 'Rasha Aziz', 'Mustafa Jaber', 'Hiba Kassem', 'Anas Qasim', 'Sana Hijazi', 'Tamer Ghoneim', 'Aya Ibrahim', 'Jamal Haddadi', 'Hala Suleiman'],
  'South Asia': ['Aarav Sharma', 'Priyanka Venkataraman', 'Rohan Iyer', 'Ananya Reddy', 'Vikram Malhotra', 'Kavya Nair', 'Siddharth Joshi', 'Meera Pillai', 'Arjun Bhatt', 'Divya Menon',
    'Rajesh Kulkarni', 'Sunita Deshpande', 'Harpreet Gill', 'Gurpreet Sandhu', 'Manpreet Dhillon', 'Lakshmi Subramanian', 'Karthik Raghavan', 'Shreya Banerjee', 'Sourav Chatterjee', 'Ishaan Kapoor',
    'Imran Qureshi', 'Ayesha Siddiqui', 'Bilal Chaudhry', 'Sana Malik', 'Usman Butt', 'Zainab Rizvi', 'Fahad Sheikh', 'Rabia Hussain', 'Tanvir Rahman', 'Nusrat Jahan',
    'Rafiq Islam', 'Shirin Akter', 'Kamal Hossain', 'Dilshan Perera', 'Nimali Fernando', 'Chaminda Jayasuriya', 'Prakash Shrestha', 'Sabina Gurung', 'Bikash Thapa', 'Anjali Rao'],
  'East Asia': ['Wei Zhang', 'Xiaoming Li', 'Jing Wang', 'Hao Chen', 'Yanping Liu', 'Jun Zhao', 'Mei Huang', 'Lei Zhou', 'Xiu Wu', 'Tao Xu',
    'Haruto Sato', 'Yui Suzuki', 'Sota Takahashi', 'Hina Tanaka', 'Ren Watanabe', 'Aoi Ito', 'Takeshi Yamamoto', 'Sakura Nakamura', 'Kenji Kobayashi', 'Yuki Kato',
    'Minjun Kim', 'Seoyeon Lee', 'Jiho Park', 'Jiwoo Choi', 'Hyunwoo Jung', 'Soyeon Kang', 'Donghyun Cho', 'Eunji Yoon', 'Sungmin Jang', 'Yerin Lim',
    'Chunhua Sun', 'Guang Ma', 'Fang Hu', 'Qiang Guo', 'Daiki Matsumoto', 'Riko Inoue', 'Shota Kimura', 'Jieun Han', 'Taeyang Shin', 'Hyejin Oh'],
  'Southeast Asia': ['Nguyen Van Minh', 'Tran Thi Lan', 'Le Hoang Nam', 'Pham Thu Trang', 'Hoang Duc Anh', 'Vu Thi Mai', 'Dang Quoc Huy', 'Bui Thanh Tung', 'Do Phuong Linh', 'Ngo Bao Chau',
    'Budi Santoso', 'Siti Rahayu', 'Agus Setiawan', 'Dewi Lestari', 'Eko Prasetyo', 'Wahyu Hidayat', 'Ratna Sari', 'Rizky Pratama', 'Ayu Wulandari', 'Bambang Susilo',
    'Maria Santos', 'Jose Reyes', 'Kristine Bautista', 'Mark Villanueva', 'Rhea Dela Cruz', 'Jun Mendoza', 'Somchai Saetang', 'Siriporn Wongsakul', 'Anan Chaiyaporn', 'Kanya Srisuk',
    'Nattapong Boonmee', 'Ahmad Faizal', 'Nurul Aisyah', 'Hafiz Rahman', 'Farah Aziz', 'Sokha Chea', 'Dara Sok', 'Aung Kyaw', 'Thida Win', 'Khamla Phommachanh'],
  'Latin America': ['Camila Rodriguez', 'Santiago Gonzalez', 'Valentina Herrera', 'Mateo Ramirez', 'Isabella Castillo', 'Sebastian Morales', 'Luciana Vargas', 'Diego Rojas', 'Mariana Gutierrez', 'Joaquin Silva',
    'Ximena Flores', 'Thiago Pereira', 'Gabriela Souza', 'Joao Oliveira', 'Larissa Costa', 'Rafael Almeida', 'Beatriz Carvalho', 'Guilherme Ribeiro', 'Fernanda Lima', 'Leonardo Araujo',
    'Renata Fuentes', 'Emiliano Navarro', 'Daniela Medina', 'Alejandro Aguilar', 'Paola Mendez', 'Andres Cardenas', 'Catalina Ospina', 'Felipe Restrepo', 'Juliana Quintero', 'Nicolas Benitez',
    'Florencia Acosta', 'Agustin Romero', 'Milagros Quispe', 'Wilmer Mamani', 'Yesenia Huaman', 'Rodrigo Saavedra', 'Constanza Munoz', 'Ignacio Bravo', 'Guadalupe Ortega', 'Esteban Paredes'],
  'Western Europe': ['Sophie Muller', 'Lukas Schneider', 'Hannah Fischer', 'Jonas Weber', 'Clara Hoffmann', 'Elias Wagner', 'Camille Dubois', 'Louis Moreau', 'Manon Lefevre', 'Hugo Girard',
    'Chloe Lambert', 'Theo Fontaine', 'Giulia Rossi', 'Lorenzo Bianchi', 'Chiara Romano', 'Matteo Colombo', 'Alessia Greco', 'Lucia Martinez', 'Pablo Ortiz', 'Alba Navarro',
    'Ines Ferreira', 'Tiago Santos', 'Daan de Vries', 'Sanne Jansen', 'Bram Visser', 'Femke Bakker', 'Oliver Bennett', 'Amelia Hughes', 'Harry Whitfield', 'Isla MacLeod',
    'Siobhan Murphy', 'Cian Byrne', 'Freya Lindqvist', 'Erik Johansson', 'Astrid Nilsson', 'Mikkel Jensen', 'Ingrid Hansen', 'Aino Virtanen', 'Eamon Doyle', 'Gwendolyn Price'],
  'Eastern Europe': ['Dmitri Volkov', 'Anastasia Ivanova', 'Sergei Morozov', 'Ekaterina Sokolova', 'Alexei Popov', 'Yulia Kuznetsova', 'Oleksandr Shevchenko', 'Oksana Bondarenko', 'Taras Kovalenko', 'Iryna Tkachenko',
    'Piotr Kowalczyk', 'Agnieszka Wojcik', 'Tomasz Kaminski', 'Katarzyna Lewandowska', 'Jakub Zielinski', 'Magdalena Szymanska', 'Jan Novak', 'Petra Svobodova', 'Tomas Dvorak', 'Lucie Cerna',
    'Andrei Popescu', 'Ioana Ionescu', 'Mihai Dumitru', 'Elena Stan', 'Bogdan Georgescu', 'Gergely Nagy', 'Zsofia Kovacs', 'Bence Toth', 'Dorottya Szabo', 'Nikola Petrovic',
    'Milica Jovanovic', 'Luka Horvat', 'Ana Kovacevic', 'Georgi Dimitrov', 'Desislava Ivanova', 'Aleksandr Smirnov', 'Vytautas Kazlauskas', 'Ieva Petrauskaite', 'Janis Berzins', 'Kristiina Tamm'],
  'Turkey, Iran and Central Asia': ['Sinem Yilmaz', 'Emre Kaya', 'Zeynep Demir', 'Burak Celik', 'Elif Sahin', 'Mert Aydin', 'Ece Ozturk', 'Kaan Arslan', 'Defne Kilic', 'Baris Dogan',
    'Reza Hosseini', 'Maryam Ahmadi', 'Ali Rezaei', 'Fatemeh Moradi', 'Hossein Karimi', 'Narges Jafari', 'Mehdi Rahimi', 'Shirin Mohammadi', 'Arash Ebrahimi', 'Parisa Ghasemi',
    'Nursultan Abenov', 'Aigerim Sarsenova', 'Timur Akhmetov', 'Dilnoza Karimova', 'Bekzod Yusupov', 'Gulnara Ismailova', 'Rustam Nazarov', 'Madina Tursunova', 'Azamat Bekov', 'Zarina Rakhimova',
    'Armen Sargsyan', 'Ani Hakobyan', 'Giorgi Beridze', 'Nino Kapanadze', 'Elchin Mammadov', 'Leyla Aliyeva', 'Farhad Safarov', 'Sevara Usmonova', 'Daniyar Omarov', 'Aysel Huseynova'],
  'North America': ['Jamal Washington', 'Keisha Robinson', 'DeShawn Jackson', 'Latoya Brooks', 'Tyrone Harris', 'Imani Coleman', 'Darnell Simmons', 'Aaliyah Jenkins', 'Malik Thompson', 'Ebony Pierce',
    'Brayden Miller', 'Kaylee Anderson', 'Hunter Wilson', 'Madison Clark', 'Cody Turner', 'Brittany Lewis', 'Dakota Walker', 'Skyler Young', 'Tanner Hall', 'Kendra Allen',
    'Ethan Wright', 'Chloe Mitchell', 'Logan Carter', 'Avery Phillips', 'Mason Campbell', 'Harper Evans', 'Wyatt Edwards', 'Riley Collins', 'Jaxon Stewart', 'Paisley Morris',
    'Lakota Redcloud', 'Winona Begay', 'Cheyenne Yazzie', 'Mackenzie Fraser', 'Gaetan Tremblay', 'Genevieve Gagnon', 'Rory Kowalski', 'Trevor Schultz', 'Shonda Mayfield', 'Marquis Bell'],
};

/** Six ordinary sentences without a cue. F = first name, N = full name. Two start a sentence with the name. */
export const SENTENCES = [
  'Sarah owes her supplier {F} money for the last order.',
  'The invoice went to {N} on Monday.',
  'Please send the signed contract to {F} before Friday.',
  'Last week {N} confirmed the delivery date.',
  '{F} paid the deposit in cash yesterday.',
  '{N} still has the spare keys.',
];

/** 300 capitalised words that are not people's names, each in a sentence. `w` is the word or phrase to check. */
export const NOT_NAMES: { w: string; s: string }[] = [
  // places
  ...['Lagos', 'Nairobi', 'Accra', 'Kampala', 'Dakar', 'Addis Ababa', 'Johannesburg', 'Harare', 'Lusaka', 'Kinshasa',
    'Casablanca', 'Cairo', 'Tunis', 'Riyadh', 'Dubai', 'Doha', 'Beirut', 'Amman', 'Tehran', 'Istanbul',
    'Mumbai', 'Delhi', 'Bangalore', 'Karachi', 'Lahore', 'Dhaka', 'Colombo', 'Kathmandu', 'Beijing', 'Shanghai',
    'Tokyo', 'Osaka', 'Seoul', 'Busan', 'Hanoi', 'Jakarta', 'Manila', 'Bangkok', 'Singapore', 'Kuala Lumpur',
    'Mexico', 'Bogota', 'Lima', 'Santiago de Chile', 'Buenos Aires', 'Brazil', 'Canada', 'Germany', 'Poland', 'Ukraine',
    'Romania', 'Hungary', 'Kazakhstan', 'Uzbekistan', 'Nigeria', 'Kenya', 'Ethiopia', 'Ghana', 'Senegal', 'Vietnam'].map((w) => ({ w, s: `We moved the office to ${w} last spring.` })),
  // companies and brands
  ...['Toyota', 'Netflix', 'Spotify', 'Safaricom', 'Shopify', 'Samsung', 'Huawei', 'Alibaba', 'Tencent', 'Siemens',
    'Unilever', 'Nestle', 'Visa', 'Mastercard', 'Jumia', 'Flutterwave', 'Paystack', 'Uber', 'Airbnb', 'Ikea',
    'Adidas', 'Nike', 'Heineken', 'Vodafone', 'Airtel', 'Ericsson', 'Nokia', 'Philips', 'Bosch', 'Volkswagen',
    'Hyundai', 'Honda', 'Nissan', 'Renault', 'Peugeot', 'Lenovo', 'Xiaomi', 'Dell', 'Cisco', 'Salesforce',
    'Zara', 'Walmart', 'Costco', 'Starbucks', 'Pepsi', 'Danone', 'Maersk', 'Emirates', 'Lufthansa', 'Ryanair'].map((w) => ({ w, s: `My cousin works for ${w} in sales.` })),
  // products and software
  ...['Excel', 'Photoshop', 'WordPress', 'Kubernetes', 'Postgres', 'Docker', 'Python', 'Linux', 'Android', 'Windows',
    'Chrome', 'Firefox', 'Safari', 'Outlook', 'Gmail', 'Notion', 'Figma', 'Jira', 'Trello', 'Zoom',
    'Slack', 'Teams', 'Word', 'PowerPoint', 'Kindle', 'Playstation', 'Xbox', 'Nintendo', 'Pixel', 'Galaxy',
    'Corolla', 'Prius', 'Golf', 'Mustang', 'Tesla', 'Bluetooth', 'Ubuntu', 'Debian', 'Redis', 'Terraform'].map((w) => ({ w, s: `The report was made in ${w} and it looks fine.` })),
  // languages
  ...['Swahili', 'Yoruba', 'Hausa', 'Igbo', 'Amharic', 'Zulu', 'Arabic', 'Hindi', 'Urdu', 'Bengali',
    'Tamil', 'Mandarin', 'Japanese', 'Korean', 'Vietnamese', 'Tagalog', 'Spanish', 'Portuguese', 'Polish', 'Turkish'].map((w) => ({ w, s: `Can you translate the letter into ${w} for me?` })),
  // nationalities
  ...['Nigerian', 'Kenyan', 'Ghanaian', 'Ethiopian', 'Senegalese', 'Egyptian', 'Moroccan', 'Saudi', 'Emirati', 'Iranian',
    'Indian', 'Pakistani', 'Chinese', 'Filipino', 'Indonesian', 'Thai', 'Mexican', 'Brazilian', 'Colombian', 'Argentine',
    'German', 'French', 'Italian', 'Dutch', 'Swedish', 'Russian', 'Ukrainian', 'Canadian', 'American', 'Australian'].map((w) => ({ w, s: `The buyer is a ${w} company with three shops.` })),
  // dates, holidays, religious and civic words
  ...['January', 'April', 'June', 'Monday', 'Thursday', 'Christmas', 'Easter', 'Ramadan', 'Eid', 'Diwali',
    'Hanukkah', 'Thanksgiving', 'Halloween', 'Bible', 'Quran', 'Parliament', 'Senate', 'Congress', 'Supreme Court', 'Ministry of Health'].map((w) => ({ w, s: `Everything changed after ${w} for the whole team.` })),
  // crypto and finance
  ...['Bitcoin', 'Ethereum', 'Solana', 'Polygon', 'Arbitrum', 'Optimism', 'Uniswap', 'Coinbase', 'Binance', 'Chainlink',
    'Cardano', 'Tether', 'Dogecoin', 'Avalanche', 'Ripple', 'Litecoin', 'Monero', 'Aave', 'Kraken', 'Metamask'].map((w) => ({ w, s: `I moved part of my savings into ${w} this year.` })),
  // ordinary words written with a capital for emphasis or in titles
  ...['Terms of Service', 'Privacy Policy', 'Annual Report', 'Board', 'Finance Team', 'Head Office', 'Customer Support', 'Marketing Plan', 'Chapter Two', 'Appendix',
    'Section Four', 'Product Manager', 'Chief Executive', 'Human Resources', 'Sales Director', 'Quarterly Review', 'Welcome Pack', 'User Guide', 'Release Notes', 'Final Draft',
    'North Wing', 'Main Street', 'City Hall', 'Central Station', 'Old Town', 'Grand Hotel', 'Silver Plan', 'Gold Member', 'Premium Tier', 'Starter Kit',
    'Black Friday', 'Cyber Monday', 'World Cup', 'Champions League', 'Olympics', 'Grammy', 'Pulitzer', 'Nobel Prize', 'Red Cross', 'United Nations'].map((w) => ({ w, s: `Read the ${w} before the meeting, it matters.` })),
  // universities, clubs, organisations and geography
  ...['Real Madrid', 'Arsenal', 'Harvard', 'Oxford', 'Stanford', 'Makerere', 'Cambridge', 'Sorbonne', 'Interpol', 'Unicef',
    'Sahara', 'Himalayas', 'Kilimanjaro', 'Nile', 'Mediterranean', 'Atlantic', 'Pacific', 'Alps', 'Andes', 'Amazon'].map((w) => ({ w, s: `She spent two years near ${w} after school.` })),
];
